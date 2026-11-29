// verify.max_review_rounds: a reviewer that has signed this many verdicts on a task
// without a pass stops holding the work. The Stop gate lets the agent stop, and the
// commit or push asks the owner, naming the open findings, instead of being denied.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { reviewerStarted, reviewerStopped, runningReviewers, signReview } from "../src/signed-review";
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
  const cwd = mkdtempSync(join(tmpdir(), "saw-cap-"));
  const git = (...a: string[]) => spawnSync("git", a, { cwd, encoding: "utf8", windowsHide: true });
  git("init", "-q", "-b", "feat/x");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  // Top-level keys must come before the [verify] table; verify keys after it.
  writeFileSync(join(cwd, "workflow.toml"), extra.startsWith("automation") ? extra + WAIVE : WAIVE + extra);
  writeFileSync(join(cwd, ".gitignore"), ".saw/\n");
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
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

test("defaults: no cap under assisted, 3 rounds under auto, and your own layers can change it", () => {
  expect(flatten(repo('automation = "assisted"\n').config)["verify.max_review_rounds"]).toBe(0);
  expect(flatten(repo().config)["verify.max_review_rounds"]).toBe(3);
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

test("at the cap the gate lets the agent stop and the commit asks the owner with the open findings", () => {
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
  expect(c.permissionDecision).toBe("ask");
  expect(c.permissionDecisionReason).toContain("still wrong 2");
  expect(c.permissionDecisionReason).toContain("2 review rounds");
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
  expect(flatten(lowered.config)["verify.max_review_rounds"]).toBe(3);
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
