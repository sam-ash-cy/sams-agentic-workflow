// Owner addition to stage 1: branch.protected, saw branch allow and pr.required.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Git } from "../src/branch";
import { layerPaths, loosens, resolve } from "../src/config";
import { DEFAULTS } from "../src/defaults";
import { guardCommand } from "../src/guard";
import { directOverride } from "../src/owner-approval";
import { allowBranch, prNudge, prOwed, protectedBranchGuard } from "../src/protected-branch";

const on = (branch: string) => (): string => branch;
const noGit: Git = () => ({ ok: false, out: "" });
// A private folder, never the shared OS temp dir: the guard may write .saw state under cwd.
const SCRATCH = mkdtempSync(join(tmpdir(), "saw-pb-"));
const guard = (cmd: string, branch: string, config = DEFAULTS) => protectedBranchGuard(config, cmd, SCRATCH, on(branch), noGit)?.decision;

test("commit, merge, cherry-pick and rebase on a protected branch are denied", () => {
  expect(guard('git commit -m "x"', "main")).toBe("deny");
  expect(guard("git merge feat/x", "release/v2.0.0")).toBe("deny");
  expect(guard("git cherry-pick abc123", "main")).toBe("deny");
  expect(guard("git rebase feat/x", "main")).toBe("deny");
  expect(guard("git switch main && git merge feat/x", "feat/x")).toBe("deny");
  expect(guard('git commit -m "x"', "feat/x")).toBeUndefined();
  expect(guard("git merge --abort", "main")).toBeUndefined();
  expect(guard("git rebase main", "feat/x")).toBeUndefined();
});

test("a push to a protected branch is denied, refspec and --all forms included", () => {
  expect(guard("git push origin HEAD:release/v2.0.0", "feat/x")).toBe("deny");
  expect(guard("git push origin feat/x:main", "feat/x")).toBe("deny");
  expect(guard("git push origin refs/heads/feat/x:refs/heads/release/v2", "feat/x")).toBe("deny");
  expect(guard("git push", "main")).toBe("deny");
  expect(guard("git push --all origin", "feat/x")).toBe("deny");
  expect(guard("git push origin --delete release/v1", "feat/x")).toBe("deny");
  expect(guard("git push -u origin feat/x", "feat/x")).toBeUndefined();
  expect(guard("git push origin v2.0.0 --tags", "feat/x")).toBeUndefined();
  const reason = protectedBranchGuard(DEFAULTS, "git push origin HEAD:release/v2.0.0", SCRATCH, on("feat/x"), noGit)?.reason ?? "";
  expect(reason).toContain("<type>/<kebab>");
  expect(reason).toContain("open a PR");
  expect(reason).toContain("saw branch allow release/v2.0.0");
});

test("guardCommand denies the protected push whatever the autonomy level", () => {
  const config = { ...DEFAULTS, autonomy: { level: "act", actions: { push: "allow", commit: "allow" } }, safety: { ...(DEFAULTS.safety as object), push: "allow" } } as typeof DEFAULTS;
  expect(guardCommand(config, "git push origin feat/x:main", SCRATCH, true)?.decision).toBe("deny");
});

test("saw branch allow lets exactly one change through, for the owner only", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-pb-"));
  expect(directOverride("saw branch allow main")).toEqual(["branch", "allow", "main"]);
  expect(() => allowBranch(dir, "main", { tty: false, env: {} }, noGit)).toThrow(/only you can/);
  allowBranch(dir, "main", { tty: false, env: {}, approved: true }, noGit);
  expect(protectedBranchGuard(DEFAULTS, 'git commit -m "x"', dir, on("main"), noGit)).toBeUndefined();
  expect(protectedBranchGuard(DEFAULTS, 'git commit -m "x"', dir, on("main"), noGit)?.decision).toBe("deny");
  // Allowed for one branch: another stays protected.
  allowBranch(dir, "release/v1", { tty: false, env: {}, approved: true }, noGit);
  expect(protectedBranchGuard(DEFAULTS, 'git commit -m "x"', dir, on("main"), noGit)?.decision).toBe("deny");
  // One allow covers the commit and the push on that branch in one command.
  allowBranch(dir, "main", { tty: false, env: {}, approved: true }, noGit);
  expect(protectedBranchGuard(DEFAULTS, 'git commit -m "x" && git push', dir, on("main"), noGit)).toBeUndefined();
});

test("git checkout of a path stays on the branch; a lone ref moves it", () => {
  expect(guard('git checkout . && git commit -am "x"', "main")).toBe("deny");
  expect(guard('git checkout HEAD src/a.ts && git commit -am "x"', "main")).toBe("deny");
  expect(guard('git checkout ./src && git commit -am "x"', "main")).toBe("deny");
  // Code review: a lone plain path (README.md, src/a.ts) was read as a branch.
  expect(guard('git checkout README.md && git commit -am "x"', "main")).toBe("deny");
  expect(guard('git checkout src/a.ts && git commit -am "x"', "main")).toBe("deny");
  expect(guard('git checkout feat/y && git commit -am "x"', "main")).toBe("deny"); // unknown to git: stays put
  const knows: Git = (args) => ({ ok: args.includes("refs/heads/feat/y"), out: "" });
  const withGit = (cmd: string) => protectedBranchGuard(DEFAULTS, cmd, SCRATCH, on("main"), knows)?.decision;
  expect(withGit('git checkout feat/y && git commit -am "x"')).toBeUndefined();
  expect(withGit('git switch feat/z && git commit -am "x"')).toBeUndefined(); // switch only takes branches
});

test("the owner may loosen branch.protected; a committed workflow.toml may only add to it", () => {
  expect(loosens("branch.protected", [])).toBe(true);
  expect(loosens("branch.protected", ["<default>", "release/*", "hotfix/*"])).toBe(false);
  const dir = mkdtempSync(join(tmpdir(), "saw-pb-cfg-"));
  writeFileSync(join(dir, "workflow.toml"), "[branch]\nprotected = []\n[pr]\nrequired = false\n");
  const r = resolve(dir, {}, layerPaths(dir));
  expect((r.config.branch as { protected: string[] }).protected).toEqual(["<default>", "release/*"]);
  expect((r.config.pr as { required: boolean }).required).toBe(true);
  writeFileSync(join(dir, "workflow.local.toml"), "[branch]\nprotected = []\n[pr]\nrequired = false\n");
  const local = resolve(dir, {}, layerPaths(dir)).config;
  expect((local.branch as { protected: string[] }).protected).toEqual([]);
  expect(guard('git commit -m "x"', "main", local)).toBeUndefined();
});

test("the agent can't loosen either key itself", () => {
  expect(guardCommand(DEFAULTS, "saw config set branch.protected '[]' --local", SCRATCH)?.decision).toBe("ask");
  expect(guardCommand(DEFAULTS, "saw config set pr.required false --global", SCRATCH)?.decision).toBe("ask");
});

// A fake git: a remote, commits ahead of the base, and HEAD as given.
const fakeGit = (branch: string, ahead: number, head = "h1"): Git => (args) => {
  if (args[0] === "branch") return { ok: true, out: branch };
  if (args[0] === "remote") return { ok: true, out: "origin" };
  if (args[0] === "rev-list") return { ok: true, out: String(ahead) };
  if (args[0] === "rev-parse") return { ok: true, out: head };
  return { ok: false, out: "" };
};
const noPr = () => ({ ok: true, out: "[]" });
const hasPr = () => ({ ok: true, out: '[{"number":7}]' });

test("pr.required: commits with no PR are owed one, a protected branch or an open PR owes nothing", () => {
  expect(prOwed(SCRATCH, DEFAULTS, fakeGit("feat/x", 2), noPr)).toBe("2 commits on feat/x that no PR covers: open a PR (pr.mode = draft)");
  expect(prOwed(SCRATCH, DEFAULTS, fakeGit("feat/x", 2), hasPr)).toBeUndefined();
  expect(prOwed(SCRATCH, DEFAULTS, fakeGit("feat/x", 0), noPr)).toBeUndefined();
  expect(prOwed(SCRATCH, DEFAULTS, fakeGit("main", 2), noPr)).toBeUndefined();
  expect(prOwed(SCRATCH, { ...DEFAULTS, pr: { required: false } }, fakeGit("feat/x", 2), noPr)).toBeUndefined();
});

test("the Stop nudge is capped: once per HEAD, twice per task", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-pb-nudge-"));
  expect(prNudge(dir, DEFAULTS, "t1", fakeGit("feat/x", 1, "a"), noPr)).toContain("open a PR");
  expect(prNudge(dir, DEFAULTS, "t1", fakeGit("feat/x", 1, "a"), noPr)).toBeUndefined();
  expect(prNudge(dir, DEFAULTS, "t1", fakeGit("feat/x", 2, "b"), noPr)).toContain("open a PR");
  expect(prNudge(dir, DEFAULTS, "t1", fakeGit("feat/x", 3, "c"), noPr)).toBeUndefined();
  expect(prNudge(dir, DEFAULTS, "t2", fakeGit("feat/x", 3, "c"), noPr)).toContain("open a PR");
});
