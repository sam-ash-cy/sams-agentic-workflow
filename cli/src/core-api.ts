// The stable surface saw core offers the org module (ADR 0005), in two forms:
//  - TypeScript: the org's source imports core only through the re-exports below, so a
//    refactor inside core can't silently break it (cli/test/org-boundary.test.ts holds this).
//  - CLI + JSON: `saw api <task|checks|review|guard|handoff> --json`, for org code that runs
//    as its own process or a future org outside this repo.
// Bump CORE_API_VERSION when a re-export or a JSON shape changes incompatibly.
// This file must not import main.ts: main imports it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "./defaults";
import { guardHook } from "./guard";
import { REVIEW_CHECKS, signedVerdict } from "./signed-review";
import { currentTask, taskStatus } from "./task";

export const CORE_API_VERSION = 1;

export type { Table, Value } from "./defaults";
export { parseToml } from "./toml";
export { writeShaped } from "./routing-guard";
export { businessFor } from "./config";
// The bus and board (plan 02) and the dispatcher (plan 03).
export { logEvent } from "./events";
export { redactText, secretLabels } from "./sanitize";
export { branchSettings } from "./branch";
export { claudeArgv, disallowed, parseSession, type Session } from "./headless";

export const API_USAGE = "  api task|checks|review|guard|handoff --json   core state as JSON for the org module (guard reads a hook payload on stdin)";

// One JSON object per call, always with the API version so a caller can refuse a
// version it doesn't know.
export function coreApi(sub: string | undefined, cwd: string, config: Table, readStdin: () => string): { code: number; out?: Record<string, unknown>; error?: string } {
  const ok = (body: Record<string, unknown>) => ({ code: 0, out: { api: CORE_API_VERSION, ...body } });
  if (sub === "task") return ok({ task: currentTask(cwd) ?? null });
  if (sub === "checks") {
    const task = currentTask(cwd);
    return ok({ status: task ? taskStatus(cwd, config, task) : null });
  }
  if (sub === "review") {
    const task = currentTask(cwd);
    const verdicts: Record<string, string | null> = {};
    if (task) for (const check of REVIEW_CHECKS) verdicts[check] = signedVerdict(cwd, task, check) ?? null;
    return ok({ task: task?.started ?? null, verdicts });
  }
  if (sub === "handoff") {
    const path = join(cwd, ".saw", "handoff.json");
    if (!existsSync(path)) return ok({ handoff: null });
    try {
      return ok({ handoff: JSON.parse(readFileSync(path, "utf8")) });
    } catch {
      return { code: 1, error: `${path} isn't valid JSON` };
    }
  }
  if (sub === "guard") {
    let input: object;
    try {
      input = JSON.parse(readStdin() || "{}");
    } catch {
      return { code: 1, error: "saw api guard: stdin isn't a JSON hook payload" };
    }
    // The same decision the PreToolUse hook would make; undefined means allow.
    return ok({ decision: guardHook(config, input, cwd) ?? null });
  }
  return { code: 1, error: `usage:\n${API_USAGE}` };
}
