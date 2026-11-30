// Plan 00 step 7: under automation = "auto" the commit and push guard is the backstop.
// The Stop block and the guard's denial name the reviewer agents still to run, the
// `saw task end` escape isn't offered, and `saw sync` sets Claude Code's Stop block cap.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { reviewersToRun, signReview } from "../src/signed-review";
import { syncStopCap } from "../src/sync-rules";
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

const git = (cwd: string, ...args: string[]): void => {
  spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
};

const WAIVE = '[verify]\nallow_unconfigured = ["test", "lint", "typecheck", "format", "build", "docs"]\n';

function repo(toml = WAIVE): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-gate2-"));
  git(cwd, "init", "-q", "-b", "feat/x");
  git(cwd, "config", "user.email", "t@example.com");
  git(cwd, "config", "user.name", "t");
  writeFileSync(join(cwd, "workflow.toml"), toml);
  writeFileSync(join(cwd, ".gitignore"), ".saw/\n");
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "init");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const pass = "Ran bun run test.\n```json\n" + JSON.stringify({ verdict: "pass", findings: [] }) + "\n```";
const commit = (config: ReturnType<typeof resolve>["config"], cwd: string) =>
  guardHook(config, { tool_name: "Bash", tool_input: { command: 'git commit -m "x"' } }, cwd)?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;

test("the Stop block names the reviewers to run and hides the task end escape", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  expect(reviewersToRun(taskStatus(cwd, config, task))).toEqual(["code-reviewer", "security-reviewer"]);
  const block = gate(cwd, config, {})!;
  expect(block.reason).toContain("code-reviewer");
  expect(block.reason).toContain("security-reviewer");
  expect(block.reason).not.toContain("saw task end");
  expect(block.reason).not.toContain("for reviews");
});

test("git commit is denied until the reviewers sign, then allowed", () => {
  const { cwd, config } = repo();
  // Trivial: one code review (D20), and the waived test check.
  startTask(cwd, "trivial", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  const denied = commit(config, cwd);
  expect(denied?.permissionDecision).toBe("deny");
  expect(denied?.permissionDecisionReason).toContain("code-reviewer");
  const t = join(mkdtempSync(join(tmpdir(), "saw-t-")), "t.jsonl");
  writeFileSync(t, "");
  signReview(cwd, config, { agent_type: "code-reviewer", agent_id: "r1", last_assistant_message: pass, agent_transcript_path: t });
  expect(commit(config, cwd)?.permissionDecision).not.toBe("deny");
}, 30_000);

test("assisted keeps the v1 Stop reason", () => {
  const { cwd, config } = repo("automation = \"assisted\"\n" + WAIVE);
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  expect(gate(cwd, config, {})?.reason).toContain("saw task end");
});

test("saw sync writes the Stop block cap under auto and takes it back out", () => {
  const { cwd, config } = repo();
  expect(flatten(config)["verify.stop_block_cap"]).toBe(3);
  const path = join(cwd, ".claude", "settings.local.json");
  const track = join(cwd, ".saw", "stop-cap.json");
  const r = syncStopCap(path, track, config);
  expect(r.changed).toBe(true);
  expect(JSON.parse(readFileSync(path, "utf8")).env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP).toBe("3");
  expect(syncStopCap(path, track, config).changed).toBe(false);
  const assisted = repo("automation = \"assisted\"\n").config;
  expect(flatten(assisted)["verify.stop_block_cap"]).toBe(0);
  syncStopCap(path, track, assisted);
  expect(JSON.parse(readFileSync(path, "utf8")).env?.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP).toBeUndefined();
});

test("a cap the user set by hand is left as it is", () => {
  const { cwd, config } = repo();
  const path = join(cwd, "settings.local.json");
  writeFileSync(path, JSON.stringify({ env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "5" } }));
  const r = syncStopCap(path, join(cwd, ".saw", "stop-cap.json"), config);
  expect(r.kept).toBe("5");
  expect(JSON.parse(readFileSync(path, "utf8")).env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP).toBe("5");
});
