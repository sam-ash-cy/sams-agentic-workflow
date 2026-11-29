// saw task waive: the owner, not the agent, may skip a review on one task. The record is
// signed with the review key, the guard denies the command to the agent, and the waiver
// and its reason show in saw task status and the report.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { stopReviewsFromPrompt, waiveReview, waivedReviews } from "../src/signed-review";
import { currentTask, endTask, gate, startTask, taskReport, taskStatus } from "../src/task";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const WAIVE = '[verify]\nallow_unconfigured = ["test", "lint", "typecheck", "format", "build", "docs"]\n';

function repo(): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-waive-"));
  const git = (...a: string[]) => spawnSync("git", a, { cwd, encoding: "utf8", windowsHide: true });
  git("init", "-q", "-b", "feat/x");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(cwd, "workflow.toml"), WAIVE);
  writeFileSync(join(cwd, ".gitignore"), ".saw/\n");
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const quiet = <T>(f: () => T): T => {
  const log = console.log;
  const err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return f();
  } finally {
    console.log = log;
    console.error = err;
  }
};

test("an owner's waiver passes the review for this task, and says so", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "trivial", "feature");
  expect(taskStatus(cwd, config, task).missing).toContain("code_review");
  waiveReview(cwd, task, "code_review", "docs-only change, reviewed by hand", { tty: true, env: {} });
  const s = taskStatus(cwd, config, task);
  expect(s.missing).not.toContain("code_review");
  expect(s.overridden).toEqual([{ check: "code_review", reason: "docs-only change, reviewed by hand" }]);
  expect(s.label).toBe("Verified");
  expect(gate(cwd, config, {})).toBeUndefined();
  expect(taskReport(cwd, config, task)).toContain("docs-only change, reviewed by hand");
}, 30_000);

test("a hand-written waiver, or one for another task, doesn't count", () => {
  const { cwd, config } = repo();
  const old = startTask(cwd, "trivial", "feature");
  waiveReview(cwd, old, "code_review", "old task", { tty: true, env: {} });
  endTask(cwd);
  const task = startTask(cwd, "trivial", "feature");
  appendFileSync(join(cwd, ".saw", "review-waivers.jsonl"), JSON.stringify({ at: new Date().toISOString(), task: task.started, check: "code_review", reason: "forged", sig: "0".repeat(64) }) + "\n");
  expect(waivedReviews(cwd, task).size).toBe(0);
  expect(taskStatus(cwd, config, task).missing).toContain("code_review");
}, 30_000);

test("saw task waive needs a check name and a reason", () => {
  const { cwd } = repo();
  const task = startTask(cwd, "trivial", "feature");
  const owner = { tty: true, env: {} };
  expect(() => waiveReview(cwd, task, "rm -rf /", "x", owner)).toThrow(/not a check name/);
  expect(() => waiveReview(cwd, task, "code_review", "  ", owner)).toThrow(/--reason/);
  waiveReview(cwd, task, "code_review", "owner said so", owner);
  expect(waivedReviews(cwd, currentTask(cwd)!).get("code_review")).toBe("owner said so");
}, 30_000);

test("a prompt telling saw to stop the reviews waives them for the task and tells the agent to stop and ask", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  for (const prompt of ["what does the review cap do?", "don't stop the reviews", "review the diff please"]) {
    expect(stopReviewsFromPrompt(cwd, prompt)).toBeUndefined();
  }
  expect(waivedReviews(cwd, task).size).toBe(0);
  const out = stopReviewsFromPrompt(cwd, "fuck off with the last review");
  expect(out).toMatch(/stop every running reviewer/i);
  expect(out).toMatch(/ask/i);
  const s = taskStatus(cwd, config, task);
  expect(s.missing.filter((c) => c.endsWith("_review"))).toEqual([]);
  expect((s.overridden ?? []).map((o) => o.check)).toContain("code_review");
  expect(gate(cwd, config, {})?.reason ?? "").not.toMatch(/reviewer/);
  for (const prompt of ["stop reviewing", "skip the reviews", "no more reviews pls", "STOP THE REVIEW"]) expect(stopReviewsFromPrompt(cwd, prompt)).toBeDefined();
}, 30_000);

test("saw task waive refuses inside Claude Code or without a terminal, however it is reached", () => {
  const { cwd } = repo();
  const task = startTask(cwd, "trivial", "feature");
  // The agent's shells carry CLAUDECODE, and its tool calls have no terminal on stdin.
  expect(() => waiveReview(cwd, task, "code_review", "x", { tty: true, env: { CLAUDECODE: "1" } })).toThrow(/your own terminal/);
  expect(() => waiveReview(cwd, task, "code_review", "x", { tty: false, env: {} })).toThrow(/your own terminal/);
  // The CLI path (as a test or an agent runs it: no terminal) refuses too.
  expect(quiet(() => run(["task", "waive", "code_review", "--reason", "x"], cwd))).not.toBe(0);
  expect(waivedReviews(cwd, task).size).toBe(0);
}, 30_000);

test("the guard denies saw task waive to the agent, quoted or not", () => {
  const { cwd, config } = repo();
  startTask(cwd, "trivial", "feature");
  // A speed bump with a clear message; waiveReview's own check is what holds.
  for (const command of ["saw task waive code_review --reason x", "bun cli/src/main.ts task waive code_review --reason x", "saw  task   waive security_review --reason=x", "cd . ; saw task waive code_review --reason x", "saw task 'waive' code_review --reason x", 'saw task wa""ive code_review --reason x']) {
    const out = guardHook(config, { tool_name: "Bash", tool_input: { command } }, cwd)?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toMatch(/only you/i);
  }
  // Nor through the PowerShell tool, which the hook matcher covers too.
  const ps = guardHook(config, { tool_name: "PowerShell", tool_input: { command: "saw task waive code_review --reason x" } }, cwd)?.hookSpecificOutput as { permissionDecision?: string } | undefined;
  expect(ps?.permissionDecision).toBe("deny");
  const hooks = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "hooks", "hooks.json"), "utf8"));
  expect(hooks.hooks.PreToolUse[0].matcher.split("|")).toContain("PowerShell");
  // Mentioning the command (a commit message, a search) is fine.
  for (const command of ['git commit -m "feat: add saw task waive"', 'rg "task waive" docs/']) {
    expect((guardHook(config, { tool_name: "Bash", tool_input: { command } }, cwd)?.hookSpecificOutput as { permissionDecisionReason?: string } | undefined)?.permissionDecisionReason ?? "").not.toMatch(/only you/i);
  }
  // Writing the waiver file is no way round: a line without the key's signature doesn't count.
}, 30_000);
