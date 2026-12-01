import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchNameGuard, branchPattern, branchSettings, detectBase, type Git } from "../src/branch";
import { baseBranch, flatten, resolve } from "../src/config";
import { DEFAULTS } from "../src/defaults";
import { itemBranch } from "../src/autopilot";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

function cfg(global = "") {
  const dir = mkdtempSync(join(tmpdir(), "saw-branch2-"));
  const paths = { global: join(dir, "g.toml"), project: join(dir, "workflow.toml"), local: join(dir, "l.toml") };
  writeFileSync(paths.global, global);
  return { dir, config: resolve(dir, {}, paths).config };
}

test("branch.types defaults to the Conventional Branch types plus hotfix, plan and release", () => {
  expect(flatten(DEFAULTS)["branch.types"]).toEqual(["feat", "fix", "hotfix", "plan", "docs", "refactor", "test", "chore", "ci", "perf", "build", "revert", "release"]);
});

test("names: lowercase, digits, hyphens and dots after a known type", () => {
  const re = branchPattern(cfg().config);
  for (const ok of ["feat/x", "feat/v2-automation-baseline", "release/v2.0.0", "hotfix/1.0.5", "plan/v2-automation-overhaul"]) expect(re.test(ok)).toBe(true);
  for (const bad of ["claude/x", "feat/X", "feat/a_b", "feat/-a", "feat/a-", "feat/a..b", "feat/", "wip/x", "feat/a/b"]) expect(re.test(bad)).toBe(false);
  // The list is a setting.
  expect(branchPattern(cfg('[branch]\ntypes = ["wip"]').config).test("wip/x")).toBe(true);
});

test("base detection: gh, then origin/HEAD, then main, then master", () => {
  const run = (answers: Record<string, { ok: boolean; out: string }>): Git => (args) => answers[args.join(" ")] ?? { ok: false, out: "" };
  const dir = mkdtempSync(join(tmpdir(), "saw-base-"));
  const remote = { remote: { ok: true, out: "origin" } };
  expect(detectBase(dir, run(remote), () => ({ ok: true, out: '{"defaultBranchRef":{"name":"trunk"}}' }))).toBe("trunk");
  // No remote: gh can't know the default branch and isn't started (slow, worst on Windows).
  let asked = false;
  expect(detectBase(dir, run({}), () => ((asked = true), { ok: true, out: '{"defaultBranchRef":{"name":"trunk"}}' }))).toBe("main");
  expect(asked).toBe(false);
  expect(detectBase(dir, run({ "symbolic-ref --quiet --short refs/remotes/origin/HEAD": { ok: true, out: "origin/develop" } }), () => ({ ok: false, out: "" }))).toBe("develop");
  expect(detectBase(dir, run({ "rev-parse --verify --quiet refs/heads/master": { ok: true, out: "abc" } }), () => ({ ok: false, out: "" }))).toBe("master");
  expect(detectBase(dir, run({}), () => ({ ok: false, out: "" }))).toBe("main");
  // A name that isn't a safe ref is never used.
  expect(detectBase(dir, run(remote), () => ({ ok: true, out: '{"defaultBranchRef":{"name":"--upload-pack=x"}}' }))).toBe("main");
});

test("auto sets branch.base and repo.protect.branch to auto; both resolve to the detected base", () => {
  const { dir, config } = cfg();
  expect(flatten(config)["branch.base"]).toBe("auto");
  // detectBase caches its answer in .saw/base.json.
  require("node:fs").mkdirSync(join(dir, ".saw"));
  writeFileSync(join(dir, ".saw", "base.json"), JSON.stringify({ base: "trunk", at: Date.now() }));
  expect(branchSettings(config, dir).base).toBe("trunk");
  expect(baseBranch(config, dir)).toBe("trunk");
});

test("guard denies creating or pushing a branch whose name breaks the convention", () => {
  const { config } = cfg();
  const g = (cmd: string, current = "feat/x") => branchNameGuard(config, cmd, process.cwd(), () => current)?.decision;
  expect(g("git switch -c claude/x")).toBe("deny");
  expect(g("git checkout -b wip")).toBe("deny");
  expect(g("git branch Temp")).toBe("deny");
  expect(g("git worktree add -b claude/y ../y")).toBe("deny");
  expect(g("git switch -c feat/x")).toBeUndefined();
  expect(g("git switch -c feat/x origin/main")).toBeUndefined();
  expect(g("git checkout -b fix/a-b")).toBeUndefined();
  expect(g("git branch -m claude/z")).toBe("deny");
  expect(g("git branch -d old")).toBeUndefined();
  expect(g("git branch --show-current")).toBeUndefined();
  expect(g("git switch main")).toBeUndefined();
  // Pushes: the destination, or the current branch when none is named.
  expect(g("git push -u origin claude/x")).toBe("deny");
  expect(g("git push", "claude/nice-hodgkin")).toBe("deny");
  expect(g("git push origin HEAD", "claude/nice-hodgkin")).toBe("deny");
  expect(g("git push origin HEAD:refs/heads/feat/ok", "claude/x")).toBeUndefined();
  expect(g("git push -u origin feat/x")).toBeUndefined();
  expect(g("git push origin v1.0.0 --tags")).toBeUndefined();
  // Shell redirections aren't refspecs.
  expect(g("git push -q -u origin feat/x 2>&1 | tail -2")).toBeUndefined();
  expect(g("git push origin feat/x >out.log 2> err.log")).toBeUndefined();
  expect(g("git switch -c feat/x 2>/dev/null")).toBeUndefined();
  expect(g("git push origin claude/x 2>&1")).toBe("deny");
  // The default branch is exempt from the naming rule.
  expect(g("git switch -c main")).toBeUndefined();
  expect(g("git checkout -b master")).toBeUndefined();
  expect(g("git branch -m master main")).toBeUndefined();
  expect(g("git push -u origin main", "main")).toBeUndefined();
  expect(g("git push origin 1f88f06:main")).toBeUndefined();
  expect(g("git push origin HEAD:refs/heads/main")).toBeUndefined();
  expect(g("git switch -c mainline")).toBe("deny");
});

test("assisted leaves branch names to the v1 rules", () => {
  const { config } = cfg('automation = "assisted"');
  expect(branchNameGuard(config, "git switch -c claude/x", process.cwd(), () => "main")).toBeUndefined();
});

test("autopilot names item branches <type>/<slug> under auto", () => {
  expect(itemBranch(cfg().config, { status: "approved", slug: "Login_Page", text: "" })).toBe("feat/login-page");
  expect(itemBranch(cfg('automation = "assisted"').config, { status: "approved", slug: "login", text: "" })).toBe("autopilot/login");
});
