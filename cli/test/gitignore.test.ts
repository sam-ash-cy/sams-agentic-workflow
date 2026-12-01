import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureGitignore, GITIGNORE_ENTRIES, trackedSaw } from "../src/init";

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "saw-gitignore-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  return dir;
}

test("the entries: saw state, local layers and code-map caches", () => {
  expect(GITIGNORE_ENTRIES).toEqual([".saw/", "workflow.local.toml", ".claude/settings.local.json", "graft/", ".trail/cache/"]);
});

test("ensureGitignore adds only what is missing and is idempotent", () => {
  const dir = repo();
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n/.saw\n");
  expect(ensureGitignore(dir)).toEqual(["workflow.local.toml", ".claude/settings.local.json", "graft/", ".trail/cache/"]);
  expect(ensureGitignore(dir)).toEqual([]);
  const text = readFileSync(join(dir, ".gitignore"), "utf8");
  expect(text.startsWith("node_modules/\n/.saw\n")).toBe(true);
  expect(ensureGitignore(dir, { dryRun: true })).toEqual([]);
});

test("git status never lists .saw/ once it is ignored", () => {
  const dir = repo();
  mkdirSync(join(dir, ".saw"));
  writeFileSync(join(dir, ".saw", "task.json"), "{}");
  ensureGitignore(dir);
  expect(git(dir, "status", "--porcelain").stdout).not.toContain(".saw");
});

test("trackedSaw finds .saw files already committed", () => {
  const dir = repo();
  mkdirSync(join(dir, ".saw"));
  writeFileSync(join(dir, ".saw", "events.jsonl"), "");
  git(dir, "add", "-f", ".saw/events.jsonl");
  git(dir, "commit", "-qm", "x");
  expect(trackedSaw(dir)).toEqual([".saw/events.jsonl"]);
});

test("saw task start repairs .gitignore", async () => {
  const { run } = await import("../src/main");
  const dir = repo();
  writeFileSync(join(dir, "workflow.toml"), "");
  writeFileSync(join(dir, ".gitignore"), "");
  run(["task", "start", "--tier", "trivial", "--playbook", "feature"], dir);
  expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".trail/cache/");
});

test("saw doctor --fix repairs .gitignore and offers to untrack .saw, untracking only with --untrack", async () => {
  const { run } = await import("../src/main");
  const dir = repo();
  writeFileSync(join(dir, "workflow.toml"), "");
  mkdirSync(join(dir, ".saw"));
  writeFileSync(join(dir, ".saw", "events.jsonl"), "");
  git(dir, "add", "-f", ".saw/events.jsonl");
  git(dir, "commit", "-qm", "x");
  const logs: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => logs.push(a.join(" "));
  try {
    run(["doctor", "--fix", "--no-plugin"], dir);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".saw/");
    expect(logs.join("\n")).toContain("git rm -r --cached .saw");
    expect(trackedSaw(dir).length).toBe(1);
    run(["doctor", "--fix", "--untrack", "--no-plugin"], dir);
    expect(trackedSaw(dir)).toEqual([]);
  } finally {
    console.log = log;
  }
});
