// Owner addition to stage 1: pr.after_merge and saw branch fresh.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Git } from "../src/branch";
import { layerPaths, resolve } from "../src/config";
import { DEFAULTS, type Table } from "../src/defaults";
import { branchFresh, mergedPrGuard, mergedPrNote, type GhCall } from "../src/merged-pr";

const on = (branch: string) => (): string => branch;
const withMode = (after_merge: string): Table => ({ ...DEFAULTS, pr: { ...(DEFAULTS.pr as Table), after_merge } });

// A repo with a remote and a .saw/ folder for the cache.
function fakeRepo(branch = "feat/x"): { dir: string; run: Git } {
  const dir = mkdtempSync(join(tmpdir(), "saw-merged-"));
  mkdirSync(join(dir, ".saw"));
  const run: Git = (args) => {
    if (args[0] === "remote") return { ok: true, out: "origin" };
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return { ok: true, out: dir };
    if (args[0] === "branch" && args[1] === "--show-current") return { ok: true, out: branch };
    return { ok: false, out: "" };
  };
  return { dir, run };
}

// gh that answers pr view per branch and counts its calls.
function fakeGh(prs: Record<string, { number: number; state: string; baseRefName?: string }>): GhCall & { calls: number } {
  const gh = ((args: string[]) => {
    gh.calls++;
    const pr = prs[args[2]!];
    return pr ? { ok: true, out: JSON.stringify(pr) } : { ok: false, out: "", err: `no pull requests found for branch "${args[2]}"` };
  }) as GhCall & { calls: number };
  gh.calls = 0;
  return gh;
}

const guard = (cmd: string, gh: GhCall, config: Table = DEFAULTS, repo = fakeRepo(), now = Date.now()) => mergedPrGuard(config, cmd, repo.dir, on("feat/x"), gh, repo.run, now);

test("a commit or push on a branch whose PR merged asks, and names saw branch fresh", () => {
  const gh = fakeGh({ "feat/x": { number: 12, state: "MERGED" } });
  const v = guard('git commit -m "x"', gh);
  expect(v?.decision).toBe("ask");
  expect(v?.reason).toContain("PR #12 for feat/x was merged");
  expect(v?.reason).toContain("saw branch fresh");
  expect(guard("git push origin feat/x", fakeGh({ "feat/x": { number: 12, state: "MERGED" } }))?.decision).toBe("ask");
});

test("pr.after_merge = deny denies; off skips without calling gh", () => {
  const gh = fakeGh({ "feat/x": { number: 12, state: "MERGED" } });
  expect(guard('git commit -m "x"', gh, withMode("deny"))?.decision).toBe("deny");
  const quiet = fakeGh({ "feat/x": { number: 12, state: "MERGED" } });
  expect(guard('git commit -m "x"', quiet, withMode("off"))).toBeUndefined();
  expect(quiet.calls).toBe(0);
});

test("a closed PR asks too; an open PR, no PR and other commands pass", () => {
  expect(guard('git commit -m "x"', fakeGh({ "feat/x": { number: 3, state: "CLOSED" } }))?.reason).toContain("was closed");
  expect(guard('git commit -m "x"', fakeGh({ "feat/x": { number: 3, state: "OPEN" } }))).toBeUndefined();
  expect(guard('git commit -m "x"', fakeGh({}))).toBeUndefined();
  const gh = fakeGh({ "feat/x": { number: 3, state: "MERGED" } });
  expect(guard("git status", gh)).toBeUndefined();
  expect(gh.calls).toBe(0);
});

test("without gh, or offline, the check is skipped with a note and never blocks", () => {
  const missing: GhCall = () => ({ ok: false, out: "", missing: true });
  const offline: GhCall = () => ({ ok: false, out: "", err: "error connecting to api.github.com" });
  expect(guard('git commit -m "x"', missing)).toBeUndefined();
  expect(guard("git push", offline)).toBeUndefined();
  const repo = fakeRepo();
  expect(mergedPrNote(repo.dir, DEFAULTS, "s1", missing, repo.run)).toContain("gh is not installed");
  const other = fakeRepo();
  expect(mergedPrNote(other.dir, DEFAULTS, "s1", offline, other.run)).toContain("offline or not signed in");
});

test("the state is cached for 5 minutes and looked up afresh after a push", () => {
  const repo = fakeRepo();
  const gh = fakeGh({ "feat/x": { number: 12, state: "OPEN" } });
  const t = Date.now();
  guard('git commit -m "a"', gh, DEFAULTS, repo, t);
  guard('git commit -m "b"', gh, DEFAULTS, repo, t + 60_000);
  expect(gh.calls).toBe(1);
  guard('git commit -m "c"', gh, DEFAULTS, repo, t + 6 * 60_000);
  expect(gh.calls).toBe(2);
  guard("git push", gh, DEFAULTS, repo, t + 6 * 60_000);
  guard('git commit -m "d"', gh, DEFAULTS, repo, t + 6 * 60_000);
  expect(gh.calls).toBe(3);
  expect(JSON.parse(readFileSync(join(repo.dir, ".saw", "pr-state.json"), "utf8"))["feat/x"].result.pr.number).toBe(12);
});

test("a protected branch is left to branch.protected; no remote means nothing to look up", () => {
  const gh = fakeGh({ main: { number: 1, state: "MERGED" } });
  const repo = fakeRepo("main");
  expect(mergedPrGuard(DEFAULTS, 'git commit -m "x"', repo.dir, on("main"), gh, repo.run)).toBeUndefined();
  const noRemote: Git = (args) => (args[0] === "remote" ? { ok: true, out: "" } : { ok: false, out: "" });
  expect(mergedPrGuard(DEFAULTS, 'git commit -m "x"', mkdtempSync(join(tmpdir(), "saw-mp-")), on("feat/x"), gh, noRemote)).toBeUndefined();
  expect(gh.calls).toBe(0);
});

test("the note says a merged PR once per session, and suggests a retarget for a stacked PR", () => {
  const repo = fakeRepo();
  const gh = fakeGh({ "feat/x": { number: 12, state: "MERGED" } });
  expect(mergedPrNote(repo.dir, DEFAULTS, "s1", gh, repo.run)).toContain("PR #12 for feat/x was merged");
  expect(mergedPrNote(repo.dir, DEFAULTS, "s1", gh, repo.run)).toBeUndefined();
  expect(mergedPrNote(repo.dir, DEFAULTS, "s2", gh, repo.run)).toContain("PR #12");
  const stacked = fakeRepo();
  const gh2 = fakeGh({ "feat/x": { number: 13, state: "OPEN", baseRefName: "feat/base" }, "feat/base": { number: 11, state: "MERGED", baseRefName: "main" } });
  expect(mergedPrNote(stacked.dir, DEFAULTS, "s1", gh2, stacked.run)).toContain("gh pr edit 13 --base main");
});

test("a committed workflow.toml may set pr.after_merge to deny, never to off", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-merged-layer-"));
  writeFileSync(join(dir, "workflow.toml"), '[pr]\nafter_merge = "off"\n');
  expect((resolve(dir, {}, layerPaths(dir)).config.pr as Table).after_merge).toBe("ask");
  writeFileSync(join(dir, "workflow.toml"), '[pr]\nafter_merge = "deny"\n');
  expect((resolve(dir, {}, layerPaths(dir)).config.pr as Table).after_merge).toBe("deny");
  writeFileSync(join(dir, "workflow.local.toml"), '[pr]\nafter_merge = "off"\n');
  expect((resolve(dir, {}, layerPaths(dir)).config.pr as Table).after_merge).toBe("off");
});

// saw branch fresh, in a real repo with a bare origin whose PR was squash-merged.
const sh = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15000 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return (r.stdout ?? "").trim();
};

test("saw branch fresh starts from the updated base and carries later commits and uncommitted changes", () => {
  const root = mkdtempSync(join(tmpdir(), "saw-fresh-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  sh(root, "init", "--bare", "-q", "-b", "main", origin);
  sh(root, "clone", "-q", origin, work);
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k!, v!);
  appendFileSync(join(work, ".git", "info", "exclude"), ".saw/\n");
  mkdirSync(join(work, ".saw"));
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", ".");
  sh(work, "commit", "-q", "-m", "base");
  sh(work, "push", "-q", "origin", "main");
  sh(work, "switch", "-q", "-c", "feat/one");
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", ".");
  sh(work, "commit", "-q", "-m", "pr work");
  const prHead = sh(work, "rev-parse", "HEAD");
  // The PR is squash-merged on the remote.
  sh(work, "switch", "-q", "main");
  sh(work, "merge", "-q", "--squash", "feat/one");
  sh(work, "commit", "-q", "-m", "squash");
  sh(work, "push", "-q", "origin", "main");
  sh(work, "switch", "-q", "feat/one");
  writeFileSync(join(work, "c.txt"), "c\n");
  sh(work, "add", ".");
  sh(work, "commit", "-q", "-m", "after merge");
  writeFileSync(join(work, "a.txt"), "a changed\n");
  writeFileSync(join(work, "d.txt"), "untracked\n");
  const gh: GhCall = () => ({ ok: true, out: JSON.stringify({ number: 5, state: "MERGED", baseRefName: "main", headRefOid: prHead }) });
  const config: Table = { ...DEFAULTS, branch: { ...(DEFAULTS.branch as Table), base: "main" } };
  const lines = branchFresh(work, "feat/two", config, undefined, gh);
  expect(lines[0]).toContain("carried 1 commit from feat/one and the uncommitted changes");
  expect(lines[1]).toContain("gh pr create --base main --draft");
  expect(sh(work, "branch", "--show-current")).toBe("feat/two");
  expect(sh(work, "log", "--format=%s", "origin/main..HEAD")).toBe("after merge");
  expect(readFileSync(join(work, "a.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("a changed\n");
  expect(existsSync(join(work, "d.txt"))).toBe(true);
  expect(sh(work, "stash", "list")).toBe("");
  expect(() => branchFresh(work, "not a name", config, undefined, gh)).toThrow("usage: saw branch fresh");
}, 30000);

test("the guards' own state files are off limits to tools (no forged PR cache or running marker)", async () => {
  const { privateAccess } = await import("../src/guard");
  expect(privateAccess({ file_path: String.raw`C:\repo\.saw\pr-state.json` }, "Write")).toBe(true);
  expect(privateAccess({ command: "echo {} > .saw/running/x.json" }, "Bash")).toBe(true);
  expect(privateAccess({ command: "cat .saw/stop-block.json" }, "Bash")).toBe(true);
  expect(privateAccess({ file_path: ".saw/hook-seen.json" }, "Edit")).toBe(true);
  expect(privateAccess({ command: "saw run test" }, "Bash")).toBe(false);
  expect(privateAccess({ file_path: ".saw/logs/test.log" }, "Read")).toBe(false);
});
