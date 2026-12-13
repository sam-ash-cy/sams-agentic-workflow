// Plan 00 step 5: under automation = "auto" a code prompt opens a task, questions and
// plan-mode prompts don't (D33, D34), write-shaped Bash needs a task, task start
// fast-forwards a branch that is behind (D31), and trail is enforced (D32).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fastForward } from "../src/branch";
import { flatten, resolve } from "../src/config";
import { routerNudge } from "../src/context";
import { guardHook } from "../src/guard";
import { routingBash } from "../src/routing-guard";
import { currentTask, reclassifyTask, startTask } from "../src/task";
import { effectiveTrailMode, noteTrailCall, saveTrailState, trailGuard, trailSetupLine } from "../src/trail";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

function project(toml = "", level?: string): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  if (level) process.env.SAW_AUTOMATION = level;
  const cwd = mkdtempSync(join(tmpdir(), "saw-prompt-"));
  writeFileSync(join(cwd, "workflow.toml"), toml);
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const text = (o: Record<string, unknown> | undefined): string => JSON.stringify(o ?? {});

test("auto: a code prompt opens a full task, not a provisional one, and names reclassify", () => {
  const { cwd, config } = project();
  expect(flatten(config)["routing.auto"]).toBe("start");
  const out = text(routerNudge(cwd, config, "add a --json flag to saw doctor"));
  const t = currentTask(cwd)!;
  expect(t.tier).toBe("standard");
  expect(t.playbook).toBe("feature");
  expect(t.provisional).toBeUndefined();
  expect(out).toContain("saw task reclassify");
});

test("auto: questions and chat open no task and print nothing (D33, D34)", () => {
  const { cwd, config } = project();
  for (const p of ["how does the gate decide?", "what is plan 00 about", "thanks, looks good", "is the guard broken?"]) {
    expect(routerNudge(cwd, config, p)).toBeUndefined();
    expect(currentTask(cwd)).toBeUndefined();
  }
});

test("auto: a prompt in plan mode opens no task (D33)", () => {
  const { cwd, config } = project();
  expect(routerNudge(cwd, config, "add a --json flag to saw doctor", { permission_mode: "plan" })).toBeUndefined();
  expect(currentTask(cwd)).toBeUndefined();
});

test("assisted keeps the provisional task", () => {
  const { cwd, config } = project("", "assisted");
  routerNudge(cwd, config, "add a --json flag to saw doctor");
  expect(currentTask(cwd)?.provisional).toBe(true);
});

test("reclassify changes tier and playbook once per task", () => {
  const { cwd, config } = project();
  startTask(cwd, "standard", "feature");
  const t = reclassifyTask(cwd, config, "complex", "debug");
  expect([t.tier, t.playbook, t.reclassified]).toEqual(["complex", "debug", true]);
  expect(() => reclassifyTask(cwd, config, "critical", "debug")).toThrow(/once/);
  expect(() => reclassifyTask(cwd, config, "nope", "debug")).toThrow();
});

test("write-shaped Bash with no task open opens a provisional task (routing.mode hard)", () => {
  // Plan 15 Part I: routing.mode is soft under auto now; the owner sets it hard.
  const { cwd, config } = project('[routing]\nmode = "hard"\n');
  for (const cmd of ["ls -la", "bun run test 2>&1", "git status --short", 'echo "a > b"', "grep -rn x cli 2>/dev/null", "git diff | head"]) {
    expect(routingBash(config, cmd, cwd)).toBeUndefined();
  }
  expect(currentTask(cwd)).toBeUndefined(); // reads open nothing
  expect(routingBash(config, "rm notes.txt", cwd)).toBeUndefined();
  expect(currentTask(cwd)?.provisional).toBe(true);
  expect(text(guardHook(config, { tool_name: "Bash", tool_input: { command: "rm notes.txt" } }, cwd))).not.toContain("no task is open");
});

test("assisted (routing.mode soft) lets write-shaped Bash through", () => {
  const { cwd, config } = project("", "assisted");
  expect(routingBash(config, "rm notes.txt", cwd)).toBeUndefined();
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15000 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function clones(): { a: string; b: string } {
  const root = mkdtempSync(join(tmpdir(), "saw-ff-"));
  const origin = join(root, "origin.git");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  const a = join(root, "a");
  const b = join(root, "b");
  for (const d of [a, b]) git(root, "clone", "--quiet", origin, d);
  for (const d of [a, b]) {
    git(d, "config", "user.email", "t@example.com");
    git(d, "config", "user.name", "t");
    git(d, "config", "commit.gpgsign", "false");
  }
  writeFileSync(join(a, "one.txt"), "1\n");
  git(a, "add", ".");
  git(a, "commit", "--quiet", "-m", "one");
  git(a, "push", "--quiet", "origin", "HEAD:main");
  git(b, "fetch", "--quiet");
  git(b, "checkout", "--quiet", "-b", "main", "origin/main");
  writeFileSync(join(b, "two.txt"), "2\n");
  git(b, "add", ".");
  git(b, "commit", "--quiet", "-m", "two");
  git(b, "push", "--quiet", "origin", "main");
  return { a, b };
}

test("D31: a clean branch that is behind fast-forwards; never rebases or resets", () => {
  const { a } = clones();
  const r = fastForward(a);
  expect(r.moved).toBe(1);
  expect(r.problem).toBeUndefined();
  expect(git(a, "log", "--oneline").split("\n").length).toBe(2);
  // Up to date: nothing to do.
  expect(fastForward(a)).toEqual({});
}, 30_000); // real clones and fetches: slow on Windows runners

test("D31: a dirty or diverged branch is left alone with one question", () => {
  const dirty = clones().a;
  writeFileSync(join(dirty, "one.txt"), "changed\n");
  expect(fastForward(dirty).problem).toMatch(/uncommitted/);
  const diverged = clones().a;
  writeFileSync(join(diverged, "three.txt"), "3\n");
  git(diverged, "add", ".");
  git(diverged, "commit", "--quiet", "-m", "three");
  expect(fastForward(diverged).problem).toMatch(/diverged/);
}, 30_000); // two sets of clones and fetches

test("D31: branch.fast_forward is on under auto, off under assisted", () => {
  expect(flatten(project().config)["branch.fast_forward"]).toBe(true);
  expect(flatten(project("", "assisted").config)["branch.fast_forward"]).toBe(false);
});

const READY = { installed: true, graftOnly: false, indexed: true, fresh: true };

test("9.3: the setup line names the fix for missing, unindexed and stale; nothing when ready", () => {
  expect(flatten(project().config)["trail.mode"]).toBe("soft"); // plan 15 Part I: a nudge by default
  const { config } = project('[trail]\nmode = "hard"\n');
  const missing = trailSetupLine(config, { installed: false, graftOnly: true, indexed: false });
  expect(missing).toContain("bun add -g @trailhq/trail-code");
  expect(missing).toContain("graft is installed");
  expect(missing).toContain("Before starting the task");
  expect(trailSetupLine(config, { ...READY, indexed: false, fresh: undefined })).toContain("trail init --agents claude");
  expect(trailSetupLine(config, { ...READY, fresh: false })).toContain("trail build");
  expect(trailSetupLine(config, READY)).toBeUndefined();
  // Soft (the default): never nags.
  expect(trailSetupLine(project("", "assisted").config, { installed: false, graftOnly: false, indexed: false })).toBeUndefined();
});

test("9.4: hard mode is soft until trail is installed and its index is fresh", () => {
  const { cwd, config } = project('[features]\ntrail = true\n[trail]\nmode = "hard"\n');
  startTask(cwd, "standard", "feature");
  const rg = { tool_name: "Bash", tool_input: { command: "rg tierFloor" } };
  // No state seen yet, missing, unindexed, stale, or unknown freshness: grep is allowed.
  expect(trailGuard(config, rg, cwd)).toBeUndefined();
  for (const s of [{ ...READY, installed: false }, { ...READY, indexed: false }, { ...READY, fresh: false }, { ...READY, fresh: undefined }]) {
    saveTrailState(cwd, s);
    expect(effectiveTrailMode(config, cwd)).toBe("soft");
    expect(trailGuard(config, rg, cwd)).toBeUndefined();
  }
  saveTrailState(cwd, READY);
  expect(effectiveTrailMode(config, cwd)).toBe("hard");
  expect(trailGuard(config, rg, cwd)?.decision).toBe("deny");
});

test("D32: raw grep on source is denied until a trail call has run in the task", () => {
  const { cwd, config } = project('[features]\ntrail = true\n[trail]\nmode = "hard"\n');
  saveTrailState(cwd, READY);
  startTask(cwd, "standard", "feature");
  for (const cmd of ["grep -rn tierFloor cli/src", "rg tierFloor", "cat cli/src/task.ts", "sed -n 1,40p cli/src/task.ts", "head -50 src/app.py"]) {
    expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: cmd } }, cwd)?.decision).toBe("deny");
  }
  expect(trailGuard(config, { tool_name: "Grep", tool_input: { pattern: "tierFloor", path: "cli/src" } }, cwd)?.decision).toBe("deny");
  // Non-code files, and output filters, are exempt.
  for (const cmd of ["cat README.md", "grep -n automation docs/FEATURES.md", "git diff | grep foo", "head -5 package.json"]) {
    expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: cmd } }, cwd)).toBeUndefined();
  }
  expect(trailGuard(config, { tool_name: "Grep", tool_input: { pattern: "x", glob: "*.md" } }, cwd)).toBeUndefined();
  // A trail call (seen by the guard) lifts it for the rest of the task.
  expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: 'trail ask "where is the gate"' } }, cwd)).toBeUndefined();
  expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: "grep -rn tierFloor cli/src" } }, cwd)).toBeUndefined();
  // A new task starts fresh.
  startTask(cwd, "standard", "feature");
  expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: "rg tierFloor" } }, cwd)?.decision).toBe("deny");
  noteTrailCall(cwd);
  expect(trailGuard(config, { tool_name: "Bash", tool_input: { command: "rg tierFloor" } }, cwd)).toBeUndefined();
});

test("D32: assisted, or trail off, never denies grep", () => {
  const a = project('[features]\ntrail = true\n', "assisted");
  startTask(a.cwd, "standard", "feature");
  expect(trailGuard(a.config, { tool_name: "Bash", tool_input: { command: "rg x" } }, a.cwd)).toBeUndefined();
  const off = project('[features]\ntrail = false\n');
  startTask(off.cwd, "standard", "feature");
  expect(trailGuard(off.config, { tool_name: "Bash", tool_input: { command: "rg x" } }, off.cwd)).toBeUndefined();
});
