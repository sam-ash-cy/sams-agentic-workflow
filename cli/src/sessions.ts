// `saw session-hook`: stamps the open task with the session that owns it. The
// CLI never sees the session id, so PostToolUse records it after a successful
// `saw task start|adhoc`, or `saw task adopt` (`saw resume`) taking a task over.

import type { Table } from "./defaults";
import { setTaskSession } from "./task";

export const UNITS = ["phase", "stage", "feature"] as const;

// At the start of a command or after a separator, so `echo "git commit"` doesn't count.
const TASK_CLAIM = /(?:^|[;&|]\s*)(?:\S*[\\/])?(?:saw"?|main\.ts)\s+(?:task\s+(?:start|adhoc|(adopt))|(resume))\b/;

export interface SessionHookInput {
  hook_event_name?: string;
  session_id?: string;
  tool_name?: string;
  tool_input?: { command?: unknown };
  tool_response?: unknown;
}

// A Bash call failed if the response reports a non-zero exit or an interrupt.
function failed(response: unknown): boolean {
  if (!response || typeof response !== "object") return false;
  const r = response as { exit_code?: unknown; exitCode?: unknown; interrupted?: unknown };
  const code = r.exit_code ?? r.exitCode;
  return r.interrupted === true || (typeof code === "number" && code !== 0);
}

// Always silent: it only records the task's owner.
export function sessionHook(cwd: string, _config: Table, input: SessionHookInput): Record<string, unknown> | undefined {
  const command = input.tool_input?.command;
  if (input.tool_name !== "Bash" || typeof command !== "string" || !input.session_id) return undefined;
  const claim = TASK_CLAIM.exec(command);
  if (claim && input.hook_event_name === "PostToolUse" && !failed(input.tool_response)) setTaskSession(cwd, input.session_id, Boolean(claim[1] ?? claim[2]));
  return undefined;
}
