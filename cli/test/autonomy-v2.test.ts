// Plan 00 step 8: under automation = "auto" commits and pushes to a convention-named
// feature branch run without asking; the base branch asks, force is denied, and a PR
// still asks. saw sync writes the matching Claude Code allow, ask and deny rules, and
// the branch types into the global fragment (D40).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { guardCommand } from "../src/guard";
import { syncBranchTypes, syncPermissionRules } from "../src/sync-rules";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const git = (cwd: string, ...args: string[]): void => {
  spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
};

// verify.mode soft so the verify guard (step 7) stays out of these cases.
function repo(branch = "feat/x", toml = '[verify]\nmode = "soft"\n[branch]\nbase = "main"\n'): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-auto-"));
  git(cwd, "init", "-q", "-b", branch);
  git(cwd, "config", "user.email", "t@example.com");
  git(cwd, "config", "user.name", "t");
  writeFileSync(join(cwd, "workflow.toml"), toml);
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "init");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

test("auto allows commit and push, keeps open_pr ask", () => {
  const f = flatten(repo().config);
  expect(f["autonomy.actions.commit"]).toBe("allow");
  expect(f["autonomy.actions.push"]).toBe("allow");
  expect(f["safety.push"]).toBe("allow");
  expect(f["autonomy.actions.open_pr"]).toBe("ask");
});

test("on a feature branch commit and push run; force is denied; a PR asks", () => {
  const { cwd, config } = repo();
  expect(guardCommand(config, 'git commit -m "x"', cwd)).toBeUndefined();
  expect(guardCommand(config, "git push -u origin feat/x", cwd)).toBeUndefined();
  expect(guardCommand(config, "git push", cwd)).toBeUndefined();
  expect(guardCommand(config, "git push --force-with-lease origin feat/x", cwd)?.decision).toBe("deny");
  expect(guardCommand(config, "git push origin +feat/x", cwd)?.decision).toBe("deny");
  expect(guardCommand(config, 'gh pr create --title "x"', cwd)?.decision).toBe("ask");
});

test("the base branch asks, for commits and pushes alike", () => {
  const { cwd, config } = repo("main");
  expect(guardCommand(config, 'git commit -m "x"', cwd)?.decision).toBe("ask");
  expect(guardCommand(config, "git push origin main", cwd)?.decision).toBe("ask");
  const feat = repo();
  expect(guardCommand(feat.config, "git push origin HEAD:main", feat.cwd)?.decision).toBe("ask");
});

test("a committed safety.push still wins over the auto default", () => {
  const cwd = repo().cwd;
  writeFileSync(join(cwd, "committed.toml"), '[safety]\npush = "never"\n');
  const none = join(cwd, "none.toml");
  const config = resolve(cwd, {}, { global: none, project: join(cwd, "committed.toml"), local: join(cwd, "workflow.toml") }).config;
  expect(guardCommand(config, "git push origin feat/x", cwd)?.decision).toBe("deny");
});

test("assisted keeps v1: commit asks, push is denied", () => {
  const { cwd, config } = repo("feat/x", 'automation = "assisted"\n');
  expect(guardCommand(config, 'git commit -m "x"', cwd)?.decision).toBe("ask");
  expect(guardCommand(config, "git push origin feat/x", cwd)?.decision).toBe("deny");
});

test("saw sync writes the allow, ask and deny rules, and takes back only its own", () => {
  const { cwd, config } = repo();
  const path = join(cwd, ".claude", "settings.local.json");
  const track = join(cwd, ".saw", "permission-rules.json");
  const r = syncPermissionRules(path, track, config);
  expect(r.changed).toBe(true);
  const p = JSON.parse(readFileSync(path, "utf8")).permissions;
  expect(p.allow).toEqual(["Bash(git commit:*)", "Bash(git push:*)"]);
  expect(p.ask).toEqual(["Bash(gh pr create:*)"]);
  expect(p.deny).toContain("Bash(git push --force:*)");
  expect(p.deny).toContain("Bash(gh pr merge:*)");
  expect(syncPermissionRules(path, track, config).changed).toBe(false);
  // The user's own rule stays when saw's are taken out.
  const s = JSON.parse(readFileSync(path, "utf8"));
  s.permissions.allow.push("Bash(ls:*)");
  writeFileSync(path, JSON.stringify(s));
  syncPermissionRules(path, track, repo("feat/x", 'automation = "assisted"\n').config);
  const after = JSON.parse(readFileSync(path, "utf8")).permissions;
  expect(after.allow).toEqual(["Bash(ls:*)"]);
  expect(after.deny ?? []).toEqual([]);
});

test("D40: saw sync writes branch.types into the global fragment", () => {
  const { cwd, config } = repo("feat/x", '[branch]\ntypes = ["feat", "fix", "docs"]\n');
  const fragment = join(cwd, "saw-workflow.md");
  writeFileSync(fragment, "# fragment\n\n<!-- saw:branch-types -->old line<!-- /saw:branch-types -->\n\nrest\n");
  expect(syncBranchTypes(fragment, config).changed).toBe(true);
  const text = readFileSync(fragment, "utf8");
  expect(text).toContain("<!-- saw:branch-types -->Branch names: `<type>/<kebab-description>`, types: feat, fix, docs.<!-- /saw:branch-types -->");
  expect(text).toContain("rest\n");
  expect(syncBranchTypes(fragment, config).changed).toBe(false);
  expect(syncBranchTypes(join(cwd, "missing.md"), config).changed).toBe(false);
});
