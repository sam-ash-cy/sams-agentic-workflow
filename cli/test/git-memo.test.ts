// treeFingerprint now reads one `git status` instead of three calls, and one guard or
// gate decision reuses git answers (withGitMemo): fewer spawns, which Windows CI needs.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeFingerprint, withGitMemo } from "../src/task";

const git = (cwd: string, ...a: string[]) => spawnSync("git", a, { cwd, windowsHide: true });
function repo(): string {
  const cwd = mkdtempSync(join(tmpdir(), "saw-memo-"));
  git(cwd, "init", "-q");
  git(cwd, "config", "user.email", "t@example.com");
  git(cwd, "config", "user.name", "t");
  git(cwd, "config", "commit.gpgsign", "false");
  return cwd;
}

test("no commit yet: every indexed and untracked file is in the fingerprint", () => {
  const cwd = repo();
  writeFileSync(join(cwd, "a.ts"), "1\n");
  git(cwd, "add", "a.ts");
  writeFileSync(join(cwd, "b.ts"), "2\n");
  expect(Object.keys(treeFingerprint(cwd)!).sort()).toEqual(["a.ts", "b.ts"]);
});

test("modified, deleted, untracked and odd names are listed; unchanged and .saw files are not", () => {
  const cwd = repo();
  for (const f of ["keep.ts", "mod.ts", "del.ts"]) writeFileSync(join(cwd, f), "x\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", "i");
  writeFileSync(join(cwd, "mod.ts"), "y\n");
  rmSync(join(cwd, "del.ts"));
  writeFileSync(join(cwd, " lead space.ts"), "z\n");
  mkdirSync(join(cwd, ".saw"));
  writeFileSync(join(cwd, ".saw", "task.json"), "{}");
  const fp = treeFingerprint(cwd)!;
  expect(Object.keys(fp).sort()).toEqual([" lead space.ts", "del.ts", "mod.ts"]);
  expect(fp["del.ts"]).toBe("deleted");
});

test("withGitMemo reuses answers inside one decision and asks again after it", () => {
  const cwd = repo();
  writeFileSync(join(cwd, "a.ts"), "1\n");
  withGitMemo(() => {
    expect(Object.keys(treeFingerprint(cwd)!)).toEqual(["a.ts"]);
    writeFileSync(join(cwd, "b.ts"), "2\n");
    expect(Object.keys(treeFingerprint(cwd)!)).toEqual(["a.ts"]);
  });
  expect(Object.keys(treeFingerprint(cwd)!).sort()).toEqual(["a.ts", "b.ts"]);
});
