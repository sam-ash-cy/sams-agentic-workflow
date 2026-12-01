// Plan 00 step 6 (ADR 0002): under automation = "auto" a review counts only when the
// matching reviewer subagent's SubagentStop signs a verdict; the main session can't
// record one. Reviewers are picked by diff size and paths, and are read-only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { committedRepo } from "./helpers";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { parseVerdict, reviewerCheck, reviewerGuard, selectReviewers, signedReviews, signReview } from "../src/signed-review";
import { currentTask, reviewEvidence, startTask, taskStatus } from "../src/task";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const git = (cwd: string, ...args: string[]): void => {
  spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
};

function repo(toml = ""): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = committedRepo("saw-signed-", { "workflow.toml": toml, ".gitignore": ".saw/\n", "a.ts": "export const a = 1;\n" }, "feat/x");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const transcript = (cwd: string, edits: string[] = []): string => {
  const path = join(cwd, "..", `t-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(path, edits.map((f) => JSON.stringify({ message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: f } }] } })).join("\n") + "\n");
  return path;
};

const message = (verdict: string, findings: unknown[] = []): string =>
  "Reviewed the diff and ran bun run test.\n```json\n" + JSON.stringify({ verdict, findings }) + "\n```";

test("auto sets verify.require_review_evidence = signed", () => {
  const { config } = repo();
  expect(flatten(config)["verify.require_review_evidence"]).toBe("signed");
});

test("reviewer agent types map to checks, with or without the plugin prefix", () => {
  expect(reviewerCheck("code-reviewer")).toBe("code_review");
  expect(reviewerCheck("sams-agentic-workflow:security-reviewer")).toBe("security_review");
  expect(reviewerCheck("scope-reviewer")).toBe("scope_review");
  expect(reviewerCheck("data-reviewer")).toBe("data_review");
  expect(reviewerCheck("port-reviewer")).toBe("port_review");
  expect(reviewerCheck("researcher")).toBeUndefined();
});

test("the verdict is the last JSON block; findings under 80 confidence are dropped", () => {
  const v = parseVerdict(message("fail", [
    { severity: "high", confidence: 95, file: "a.ts", line: 1, evidence: "x" },
    { severity: "low", confidence: 40, file: "a.ts", line: 2, evidence: "guess" },
  ]))!;
  expect(v.verdict).toBe("fail");
  expect(v.findings.length).toBe(1);
  expect(parseVerdict("verdict: pass")).toBeUndefined();
  expect(parseVerdict('{"verdict": "maybe"}')).toBeUndefined();
});

test("a code-reviewer's SubagentStop signs a record that passes the check; the main session's record doesn't count", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  // The main session can't record a pass.
  const refused = reviewEvidence(cwd, config, task, "code_review", "pass");
  expect(refused.problem).toContain("signed");
  // Signed by the hook.
  const rec = signReview(cwd, config, { agent_type: "code-reviewer", agent_id: "a1", last_assistant_message: message("pass"), agent_transcript_path: transcript(cwd) });
  expect(rec?.check).toBe("code_review");
  expect(rec?.sig).toMatch(/^[0-9a-f]{64}$/);
  signReview(cwd, config, { agent_type: "security-reviewer", agent_id: "a2", last_assistant_message: message("pass"), agent_transcript_path: transcript(cwd) });
  const s = taskStatus(cwd, config, currentTask(cwd)!);
  expect(s.passed).toContain("code_review");
  expect(s.passed).toContain("security_review");
});

test("a hand-written or edited signed record is ignored", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 3;\n");
  signReview(cwd, config, { agent_type: "code-reviewer", agent_id: "a1", last_assistant_message: message("fail", [{ severity: "high", confidence: 90, file: "a.ts", line: 1, evidence: "bug" }]), agent_transcript_path: transcript(cwd) });
  const file = join(cwd, ".saw", "signed-reviews.jsonl");
  const line = JSON.parse(readFileSync(file, "utf8").trim().split("\n").pop()!) as Record<string, unknown>;
  appendFileSync(file, JSON.stringify({ ...line, verdict: "pass", findings: [] }) + "\n");
  appendFileSync(file, JSON.stringify({ ...line, verdict: "pass", findings: [], sig: "0".repeat(64) }) + "\n");
  const task = currentTask(cwd)!;
  const reviews = signedReviews(cwd, task).filter((r) => r.check === "code_review");
  expect(reviews.length).toBe(1);
  expect(reviews[0]!.verdict).toBe("fail");
  expect(taskStatus(cwd, config, task).failed).toContain("code_review");
});

test("a review of an older tree is stale: the check is missing again", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 4;\n");
  signReview(cwd, config, { agent_type: "code-reviewer", agent_id: "a1", last_assistant_message: message("pass"), agent_transcript_path: transcript(cwd) });
  writeFileSync(join(cwd, "a.ts"), "export const a = 5;\n");
  expect(taskStatus(cwd, config, currentTask(cwd)!).missing).toContain("code_review");
});

test("a reviewer that edited files isn't signed, nor is a non-reviewer or a message without a verdict", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  expect(signReview(cwd, config, { agent_type: "code-reviewer", last_assistant_message: message("pass"), agent_transcript_path: transcript(cwd, [join(cwd, "a.ts")]) })).toBeUndefined();
  expect(signReview(cwd, config, { agent_type: "researcher", last_assistant_message: message("pass"), agent_transcript_path: transcript(cwd) })).toBeUndefined();
  expect(signReview(cwd, config, { agent_type: "code-reviewer", last_assistant_message: "looks fine", agent_transcript_path: transcript(cwd) })).toBeUndefined();
  expect(existsSync(join(cwd, ".saw", "signed-reviews.jsonl"))).toBe(false);
});

test("reviewer selection by diff size, sensitive paths, docs-only and trivial tier", () => {
  const { cwd, config } = repo();
  let task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 6;\n");
  expect(selectReviewers(cwd, config, task).checks).toEqual(["code_review", "security_review"]);
  writeFileSync(join(cwd, "b.ts"), "x\n".repeat(50));
  expect(selectReviewers(cwd, config, task).checks).toEqual(["code_review", "security_review", "scope_review"]);
  writeFileSync(join(cwd, "c.ts"), "x\n".repeat(200));
  expect(selectReviewers(cwd, config, task).checks).toEqual(["code_review", "security_review", "scope_review", "data_review"]);

  const small = repo();
  task = startTask(small.cwd, "standard", "feature");
  mkdirSync(join(small.cwd, "src", "auth"), { recursive: true });
  writeFileSync(join(small.cwd, "src", "auth", "login.ts"), "x\n");
  expect(selectReviewers(small.cwd, small.config, task).checks).toEqual(["code_review", "security_review", "scope_review", "data_review"]);

  const docs = repo();
  task = startTask(docs.cwd, "standard", "feature");
  writeFileSync(join(docs.cwd, "README.md"), "# hi\n");
  const d = selectReviewers(docs.cwd, docs.config, task);
  expect(d.checks).toEqual(["code_review"]);
  expect(d.skipped.find((s) => s.check === "security_review")?.why).toContain("docs-only");

  const triv = repo();
  task = startTask(triv.cwd, "trivial", "feature");
  writeFileSync(join(triv.cwd, "a.ts"), "export const a = 7;\n");
  expect(selectReviewers(triv.cwd, triv.config, task).checks).toEqual(["code_review"]);

  const port = repo();
  task = { ...startTask(port.cwd, "standard", "feature"), port_from: "https://github.com/a/b" };
  writeFileSync(join(port.cwd, "a.ts"), "export const a = 8;\n");
  expect(selectReviewers(port.cwd, port.config, task).checks).toContain("port_review");
}, 30_000); // five real repos: slow on a loaded Windows machine

test("taskStatus requires the selected reviewers, not only code and security", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "b.ts"), "x\n".repeat(50));
  const s = taskStatus(cwd, config, currentTask(cwd)!);
  expect(s.missing).toContain("scope_review");
  expect(s.reviewers?.checks).toContain("scope_review");
});

test("reviewers are read-only: edits, write-shaped Bash, commit and push are denied for their agent_type", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  const deny = (tool: string, input: Record<string, unknown>, agent = "sams-agentic-workflow:code-reviewer"): string =>
    JSON.stringify(guardHook(config, { tool_name: tool, session_id: "s", agent_id: "r1", agent_type: agent, tool_input: input } as Parameters<typeof guardHook>[1], cwd) ?? {});
  expect(deny("Edit", { file_path: join(cwd, "a.ts") })).toContain("read-only");
  expect(deny("Bash", { command: "echo x > a.ts" })).toContain("read-only");
  expect(deny("Bash", { command: "git commit -m x" })).toContain("read-only");
  expect(deny("Bash", { command: "git push" })).toContain("read-only");
  expect(reviewerGuard({ tool_name: "Bash", agent_type: "code-reviewer", tool_input: { command: "bun run test" } })).toBeUndefined();
  // The narrowed runs reviewers reach for: the agent files tell them to run the covering tests.
  for (const command of ["bun run test cli/test/a.test.ts", "bun test cli/test/a.test.ts", "cd cli && bun test test/a.test.ts", "saw run test"])
    expect(reviewerGuard({ tool_name: "Bash", agent_type: "code-reviewer", tool_input: { command } })).toBeUndefined();
  for (const command of ["bun test --preload ./x.ts a.test.ts", "bun x.ts", "saw run test --fix", "saw task record code_review pass"])
    expect(reviewerGuard({ tool_name: "Bash", agent_type: "code-reviewer", tool_input: { command } })?.decision).toBe("deny");
  expect(reviewerGuard({ tool_name: "Read", agent_type: "code-reviewer", tool_input: { file_path: "a.ts" } })).toBeUndefined();
  expect(reviewerGuard({ tool_name: "Edit", agent_type: "implementer", tool_input: { file_path: "a.ts" } })).toBeUndefined();
});

test("the new reviewer agents exist, are read-only and ask for the JSON verdict", () => {
  const root = join(import.meta.dir, "..", "..", "agents");
  for (const name of ["code-reviewer", "security-reviewer", "scope-reviewer", "data-reviewer", "port-reviewer"]) {
    const text = readFileSync(join(root, `${name}.md`), "utf8");
    expect(text).toMatch(/^tools: Read, Grep, Glob, Bash$/m);
    expect(text).toMatch(/^disallowedTools: Edit, Write, MultiEdit, NotebookEdit$/m);
    expect(text).toContain('"verdict"');
    expect(text).toContain("confidence");
    // The test command the file names must get past the reviewer guard.
    const named = /Run the covering tests with `([^`]+)`/.exec(text)?.[1];
    expect(named).toBeDefined();
    expect(reviewerGuard({ tool_name: "Bash", agent_type: name, tool_input: { command: named!.replace(/<[^>]+>/g, "cli/test/a.test.ts") } })).toBeUndefined();
  }
  expect(readFileSync(join(root, "security-reviewer.md"), "utf8")).toContain("OWASP Top 10:2025");
});

test("assisted keeps the v1 evidence mode", () => {
  process.env.SAW_AUTOMATION = "assisted";
  const { config } = repo();
  expect(flatten(config)["verify.require_review_evidence"]).toBe("off");
});

// A reviewer subagent launched from the main checkout can review a sibling worktree:
// its verdict names that checkout and is signed there, if the reviewer looked at it.
function worktreePair(): { main: string; wt: string; config: ReturnType<typeof resolve>["config"] } {
  const { cwd: main, config } = repo();
  const wt = join(main, "..", `wt-${Math.random().toString(36).slice(2)}`);
  git(main, "worktree", "add", "-q", "-b", "feat/y", wt);
  return { main, wt, config };
}
const lookedAt = (cwd: string, path: string): string => {
  const t = transcript(cwd);
  appendFileSync(t, JSON.stringify({ message: { content: [{ type: "tool_use", name: "Bash", input: { command: `git -C ${path} diff` } }] } }) + "\n");
  return t;
};
const named = (verdict: string, checkout: string): string =>
  "Reviewed.\n```json\n" + JSON.stringify({ verdict, findings: [], checkout }) + "\n```";

test("a verdict naming a sibling worktree is signed in that worktree", () => {
  const { main, wt, config } = worktreePair();
  startTask(wt, "standard", "feature");
  const s = signReview(main, config, { agent_type: "code-reviewer", agent_id: "r1", last_assistant_message: named("pass", wt), agent_transcript_path: lookedAt(main, wt) });
  expect(s?.verdict).toBe("pass");
  expect(signedReviews(wt, currentTask(wt)!).map((r) => r.check)).toEqual(["code_review"]);
  expect(existsSync(join(main, ".saw", "signed-reviews.jsonl"))).toBe(false);
});

test("a named checkout is refused when the reviewer never looked at it", () => {
  const { main, wt, config } = worktreePair();
  startTask(wt, "standard", "feature");
  expect(signReview(main, config, { agent_type: "code-reviewer", last_assistant_message: named("pass", wt), agent_transcript_path: transcript(main) })).toBeUndefined();
  expect(signedReviews(wt, currentTask(wt)!)).toEqual([]);
});

test("a named checkout from another repository is refused", () => {
  const { main, config } = worktreePair();
  const other = repo().cwd;
  startTask(other, "standard", "feature");
  expect(signReview(main, config, { agent_type: "code-reviewer", last_assistant_message: named("pass", other), agent_transcript_path: lookedAt(main, other) })).toBeUndefined();
  expect(signedReviews(other, currentTask(other)!)).toEqual([]);
});

test("reviewer agents say to name the checkout they reviewed", () => {
  for (const name of ["code-reviewer", "security-reviewer", "scope-reviewer", "data-reviewer", "port-reviewer"])
    expect(readFileSync(join(import.meta.dir, "..", "..", "agents", `${name}.md`), "utf8")).toContain('"checkout"');
});
