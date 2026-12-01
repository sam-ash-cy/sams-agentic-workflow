// verify.max_review_rounds: a reviewer that has signed this many verdicts on a task
// without a pass stops holding the work. The Stop gate lets the agent stop, and the
// commit or push asks the owner, naming the open findings, instead of being denied.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { committedRepo } from "./helpers";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { grantRounds, reviewerStarted, reviewerStopped, reviewRounds, runningReviewers, signReview, waiveReviews } from "../src/signed-review";
import { gate, startTask, taskStatus } from "../src/task";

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

function repo(extra = ""): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = committedRepo("saw-cap-", { "workflow.toml": extra.startsWith("automation") ? extra + WAIVE : WAIVE + extra, ".gitignore": ".saw/\n", "a.ts": "export const a = 1;\n" }, "feat/x");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

function failRound(cwd: string, config: ReturnType<typeof resolve>["config"], n: number): void {
  writeFileSync(join(cwd, "a.ts"), `export const a = ${n + 10};\n`);
  const t = join(mkdtempSync(join(tmpdir(), "saw-t-")), "t.jsonl");
  writeFileSync(t, "");
  const verdict = "```json\n" + JSON.stringify({ verdict: "fail", findings: [{ severity: "high", confidence: 90, file: "a.ts", line: 1, evidence: `still wrong ${n}` }] }) + "\n```";
  signReview(cwd, config, { agent_type: "code-reviewer", agent_id: `r${n}`, last_assistant_message: verdict, agent_transcript_path: t });
}

const commit = (config: ReturnType<typeof resolve>["config"], cwd: string) =>
  guardHook(config, { tool_name: "Bash", tool_input: { command: 'git commit -m "x"' } }, cwd)?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;

test("defaults: no cap under assisted, 2 rounds under auto, and your own layers can change it", () => {
  expect(flatten(repo('automation = "assisted"\n').config)["verify.max_review_rounds"]).toBe(0);
  expect(flatten(repo().config)["verify.max_review_rounds"]).toBe(2);
  // repo() loads workflow.toml as the local layer: yours, so it may lower the cap too.
  expect(flatten(repo("max_review_rounds = 1\n").config)["verify.max_review_rounds"]).toBe(1);
  expect(flatten(repo("max_review_rounds = 8\n").config)["verify.max_review_rounds"]).toBe(8);
});

test("under the cap a failing review still blocks and the commit is denied", () => {
  const { cwd, config } = repo("max_review_rounds = 2\n");
  const task = startTask(cwd, "trivial", "feature");
  failRound(cwd, config, 1);
  expect(taskStatus(cwd, config, task).label).toBe("Blocked");
  expect(commit(config, cwd)?.permissionDecision).toBe("deny");
});

test("at the cap the gate lets the agent stop and the commit is denied until the owner decides", () => {
  const { cwd, config } = repo("max_review_rounds = 2\n");
  const task = startTask(cwd, "trivial", "feature");
  failRound(cwd, config, 1);
  failRound(cwd, config, 2);
  const s = taskStatus(cwd, config, task);
  expect(s.capped).toEqual(["code_review"]);
  expect(s.failed).toEqual([]);
  expect(s.label).toBe("Partially verified");
  expect(gate(cwd, config, {})).toBeUndefined();
  const c = commit(config, cwd)!;
  expect(c.permissionDecision).toBe("deny");
  expect(c.permissionDecisionReason).toContain("still wrong 2");
  expect(c.permissionDecisionReason).toContain("2 review rounds");
  expect(c.permissionDecisionReason).toContain("Run another round");
  expect(c.permissionDecisionReason).toContain("Accept as verified, commit and push");
  expect(c.permissionDecisionReason).toContain("task reopen code_review");
  expect(c.permissionDecisionReason).toContain("task waive code_review");
}, 30_000);

const launch = (config: ReturnType<typeof resolve>["config"], cwd: string, agent: string) =>
  guardHook(config, { tool_name: "Agent", tool_input: { subagent_type: agent, prompt: "review" } }, cwd)?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;

test("at the cap the guard denies launching that reviewer again, and only that one", () => {
  const { cwd, config } = repo("max_review_rounds = 1\n");
  startTask(cwd, "trivial", "feature");
  expect(launch(config, cwd, "sams-agentic-workflow:code-reviewer")?.permissionDecision).not.toBe("deny");
  failRound(cwd, config, 1);
  const d = launch(config, cwd, "sams-agentic-workflow:code-reviewer")!;
  expect(d.permissionDecision).toBe("deny");
  expect(d.permissionDecisionReason).toContain("Run another round");
  expect(launch(config, cwd, "security-reviewer")?.permissionDecision).not.toBe("deny");
}, 30_000);

test("a verdict signed after the cap isn't recorded, and the owner's reopen grants one more round", () => {
  const { cwd, config } = repo("max_review_rounds = 1\n");
  const task = startTask(cwd, "trivial", "feature");
  failRound(cwd, config, 1);
  failRound(cwd, config, 2);
  expect(reviewRounds(cwd, task, "code_review").rounds).toBe(1);
  // Only the owner, in their own terminal, reopens.
  expect(() => grantRounds(cwd, task, "code_review", 1, { tty: true, env: { CLAUDECODE: "1" } })).toThrow("only you");
  expect(guardHook(config, { tool_name: "PowerShell", tool_input: { command: "bun cli/src/main.ts task reopen code_review" } }, cwd)?.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  // An invalid name anywhere in the list grants nothing.
  expect(() => grantRounds(cwd, task, ["code_review", "bad name"], 1, { tty: true, env: {} })).toThrow("not a check name");
  expect(taskStatus(cwd, config, task).capped).toEqual(["code_review"]);
  grantRounds(cwd, task, "code_review", 1, { tty: true, env: {} });
  expect(taskStatus(cwd, config, task).capped ?? []).toEqual([]);
  expect(launch(config, cwd, "code-reviewer")?.permissionDecision).not.toBe("deny");
  failRound(cwd, config, 3);
  expect(reviewRounds(cwd, task, "code_review").rounds).toBe(2);
  expect(taskStatus(cwd, config, task).capped).toEqual(["code_review"]);
  // A copied grant line counts once: the agent can't replay the owner's reopen.
  const rounds = join(cwd, ".saw", "review-rounds.jsonl");
  appendFileSync(rounds, readFileSync(rounds, "utf8"));
  expect(taskStatus(cwd, config, task).capped).toEqual(["code_review"]);
}, 60_000);

test("the owner's waive accepts a capped review: commit is no longer denied for it", () => {
  const { cwd, config } = repo("max_review_rounds = 1\n");
  const task = startTask(cwd, "trivial", "feature");
  failRound(cwd, config, 1);
  waiveReviews(cwd, task, ["code_review"], "accepted at the cap", { tty: true, env: {} });
  expect(taskStatus(cwd, config, task).capped ?? []).toEqual([]);
  expect(commit(config, cwd)?.permissionDecision).not.toBe("deny");
}, 30_000);

test("at the cap, force-push and the base branch are still denied, and the ask is bounded", () => {
  const { cwd, config } = repo("max_review_rounds = 1\n");
  startTask(cwd, "trivial", "feature");
  for (let n = 1; n <= 12; n++) failRound(cwd, config, n);
  const push = (command: string) => (guardHook(config, { tool_name: "Bash", tool_input: { command } }, cwd)?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined);
  expect(push("git push --force origin feat/x")?.permissionDecision).toBe("deny");
  expect(push("git push origin main")?.permissionDecision).not.toBe("allow");
  const reason = push("git commit -m x")?.permissionDecisionReason ?? "";
  expect(reason.length).toBeLessThanOrEqual(1500);
}, 60_000);

test("a committed workflow.toml can raise the cap or turn it off, never lower it", () => {
  const { cwd } = repo();
  writeFileSync(join(cwd, "workflow.toml"), "[verify]\nmax_review_rounds = 1\n");
  const none = join(cwd, "none.toml");
  const lowered = resolve(cwd, {}, { global: none, project: join(cwd, "workflow.toml"), local: none });
  expect(flatten(lowered.config)["verify.max_review_rounds"]).toBe(2);
  expect(lowered.warnings.join(" ")).toContain("max_review_rounds");
  writeFileSync(join(cwd, "workflow.toml"), "[verify]\nmax_review_rounds = 0\n");
  expect(flatten(resolve(cwd, {}, { global: none, project: join(cwd, "workflow.toml"), local: none }).config)["verify.max_review_rounds"]).toBe(0);
  writeFileSync(join(cwd, "workflow.toml"), "[verify]\nmax_review_rounds = 9\n");
  expect(flatten(resolve(cwd, {}, { global: none, project: join(cwd, "workflow.toml"), local: none }).config)["verify.max_review_rounds"]).toBe(9);
});

test("a reviewer already running isn't asked for again, and a gate waiting only on running reviewers lets the agent stop", () => {
  const { cwd, config } = repo();
  startTask(cwd, "trivial", "feature");
  expect(gate(cwd, config, {})?.reason).toContain("Run the code-reviewer agent");
  reviewerStarted(cwd, { agent_type: "sams-agentic-workflow:code-reviewer", agent_id: "a1" });
  expect(runningReviewers(cwd)).toEqual(["code-reviewer"]);
  // Only the running review is missing: nothing to do but wait for its SubagentStop.
  expect(gate(cwd, config, {})).toBeUndefined();
  // Its stop clears it, signed or not, so a reviewer that died is asked for again.
  reviewerStopped(cwd, { agent_type: "sams-agentic-workflow:code-reviewer", agent_id: "a1" });
  expect(gate(cwd, config, {})?.reason).toContain("Run the code-reviewer agent");
  // A start with no stop for over 30 minutes is stale.
  reviewerStarted(cwd, { agent_type: "code-reviewer", agent_id: "a2" }, Date.now() - 31 * 60_000);
  expect(runningReviewers(cwd)).toEqual([]);
  // A start dated in the future never counts (a hand-written entry can't hold off the gate).
  reviewerStarted(cwd, { agent_type: "code-reviewer", agent_id: "a3" }, Date.now() + 60_000);
  expect(runningReviewers(cwd)).toEqual([]);
}, 30_000);

test("a failed review is acted on even while its reviewer is listed as running", () => {
  const { cwd, config } = repo();
  startTask(cwd, "trivial", "feature");
  failRound(cwd, config, 1);
  // A lost SubagentStop update leaves the entry behind; the failure still blocks.
  reviewerStarted(cwd, { agent_type: "code-reviewer", agent_id: "a9" });
  expect(gate(cwd, config, {})?.decision).toBe("block");
}, 30_000);

test("with one reviewer running and another missing, the gate names only the missing one to run", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  reviewerStarted(cwd, { agent_type: "code-reviewer", agent_id: "a1" });
  const reason = gate(cwd, config, {})?.reason ?? "";
  expect(reason).toContain("security-reviewer");
  expect(reason).not.toContain("Run the code-reviewer");
  expect(reason).toContain("code-reviewer is still running");
}, 30_000);

test("a capped review never hides another missing check", () => {
  const { cwd, config } = repo("max_review_rounds = 1\n");
  const task = startTask(cwd, "standard", "feature");
  failRound(cwd, config, 1);
  const s = taskStatus(cwd, config, task);
  expect(s.capped).toContain("code_review");
  expect(s.missing).toContain("security_review");
  expect(gate(cwd, config, {})?.reason).toContain("security-reviewer");
  expect(commit(config, cwd)?.permissionDecision).toBe("deny");
}, 30_000); // real repos, signing and status: several git calls each
