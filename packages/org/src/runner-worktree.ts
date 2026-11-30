// The worktree runner (plan 03 step 4): the session runner in the item's own git worktree
// and branch (saw-org/<item>, under .saw/worktrees/), so agents that write code never
// share a checkout. Like autopilot, it never merges or pushes to the base branch.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { headlessRunner, type HeadlessOptions } from "./runner-session";
import type { Runner } from "./runner";

export const worktreePath = (cwd: string, item: string): string => join(cwd, ".saw", "worktrees", item);
export const worktreeBranch = (item: string): string => `saw-org/${item}`;

export type Git = (args: string[], cwd: string) => { code: number; out: string };
const realGit: Git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

// The item's worktree, created on its first run and reused after (a retry continues there).
export function prepareWorktree(cwd: string, item: string, base: string, git: Git = realGit): string {
  const path = worktreePath(cwd, item);
  if (existsSync(path)) return path;
  const branch = worktreeBranch(item);
  const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd).code === 0;
  const r = git(exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, base], cwd);
  if (r.code !== 0) throw new Error(`git worktree add for ${item} failed: ${r.out.trim()}`);
  return path;
}

export function worktreeRunner(o: Omit<HeadlessOptions, "id" | "prepare"> & { git?: Git }): Runner {
  return headlessRunner({ ...o, id: "worktree", prepare: (a) => prepareWorktree(o.cwd, a.item.id, o.base ?? "HEAD", o.git) });
}
