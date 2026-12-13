// Plan 15 stage 1: the [sessions] new_per gate is gone. The session hook only stamps the open
// task with the session that started (or adopted) it, and never says anything.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "../src/config";
import { sessionHook, type SessionHookInput } from "../src/sessions";
import { currentTask, startTask } from "../src/task";

function project(): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-sessions-"));
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: none }).config };
}

const bash = (command: string, session_id = "s1", tool_response?: unknown): SessionHookInput =>
  ({ hook_event_name: "PostToolUse", session_id, tool_name: "Bash", tool_input: { command }, tool_response });

test("a task start stamps the session, silently; a failed or echoed one doesn't", () => {
  const { cwd, config } = project();
  startTask(cwd, "standard", "feature");
  expect(sessionHook(cwd, config, bash('echo "saw task start"'))).toBeUndefined();
  expect(currentTask(cwd)?.session).toBeUndefined();
  expect(sessionHook(cwd, config, bash("saw task start --tier standard", "s1", { exit_code: 1 }))).toBeUndefined();
  expect(currentTask(cwd)?.session).toBeUndefined();
  expect(sessionHook(cwd, config, bash("saw task start --tier standard"))).toBeUndefined();
  expect(currentTask(cwd)?.session).toBe("s1");
});

test("saw task adopt takes the open task over for the new session", () => {
  const { cwd, config } = project();
  startTask(cwd, "standard", "feature");
  sessionHook(cwd, config, bash("saw task start --tier standard", "s1"));
  // A second start doesn't steal another session's task; adopt does.
  sessionHook(cwd, config, bash("saw task start --tier standard", "s2"));
  expect(currentTask(cwd)?.session).toBe("s1");
  sessionHook(cwd, config, bash("saw task adopt", "s2"));
  expect(currentTask(cwd)?.session).toBe("s2");
});
