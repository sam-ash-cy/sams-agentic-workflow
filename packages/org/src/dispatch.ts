// The org module's entry point for the dispatcher (plan 03; layout of ADR 0005 / PR #99).
// saw core runs it as a separate process with {config, cwd} as JSON on stdin and never
// imports this package:
//   saw org tick                one dispatch pass
//   saw org run [--ticks N]     tick every org.tick_seconds until saw org stop (or N ticks)
//   saw org stop                halt dispatch, stop runs at a safe point, release their items
//   saw org status              what is running, waiting and blocked, and why

import { readFileSync } from "node:fs";
import type { Table } from "./core";
import { lockedTick, readDispatch, resume, statusLines, stop, type OrgDeps } from "./org";
import type { Runner } from "./runner";
import { headlessRunner } from "./runner-session";
import { subagentRunner } from "./runner-subagent";
import { worktreeRunner } from "./runner-worktree";

export const ORG_DISPATCH_USAGE = `  org tick                           one dispatch pass: collect finished runs, start new ones (plan 03)
  org run [--ticks N]                tick every org.tick_seconds until saw org stop
  org stop                           halt dispatch; stop runs at a safe point and release their items
  org status                         what is running, waiting and blocked, and why`;

// A runner runs only when [runners] enables it and, for the ones that start claude -p sessions
// or worktrees, when the same settings the guard holds those to allow it (plan 03 H1).
export function runnerAllowed(config: Table, id: string): boolean {
  if ((((config.runners ?? {}) as Record<string, { enabled?: boolean }>)[id]?.enabled ?? true) === false) return false;
  if (id === "subagent") return true;
  const features = (config.features ?? {}) as Record<string, unknown>;
  const autonomy = (config.autonomy ?? {}) as { level?: string; actions?: Record<string, string> };
  if (features.parallel_sessions !== true || autonomy.level === "suggest" || autonomy.actions?.spawn_sessions === "never") return false;
  return id !== "worktree" || features.worktrees === true;
}

export function realRunners(cwd: string, config: Table): Map<string, Runner> {
  const base = (((config.branch ?? {}) as Table).base as string | undefined) || "main";
  return new Map<string, Runner>([
    ["worktree", worktreeRunner({ cwd, enabled: runnerAllowed(config, "worktree"), base })],
    ["session", headlessRunner({ id: "session", cwd, enabled: runnerAllowed(config, "session"), base })],
    ["subagent", subagentRunner(cwd, runnerAllowed(config, "subagent"))],
  ]);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function orgDispatch(sub: string | undefined, args: string[], cwd: string, config: Table, deps: OrgDeps = { runners: realRunners(cwd, config) }): Promise<number> {
  if (sub === "status") {
    for (const l of statusLines(cwd)) console.log(l);
    return 0;
  }
  if (sub === "stop") {
    console.log(`org stop: ${await stop(cwd, config, deps)} run(s) stopped; dispatch halted (saw org run resumes)`);
    return 0;
  }
  if (sub === "tick" || sub === "run") {
    const i = args.indexOf("--ticks");
    const max = sub === "tick" ? 1 : i >= 0 ? Number(args[i + 1]) : Infinity;
    if (!(max >= 1)) {
      console.error("saw: --ticks needs a whole number, 1 or more");
      return 1;
    }
    if (sub === "run") {
      try {
        await resume(cwd);
      } catch (e) {
        console.error(`saw: ${(e as Error).message}`);
        return 1;
      }
    }
    const seconds = Number(((config.org ?? {}) as Table).tick_seconds) || 60;
    for (let n = 0; n < max; n++) {
      if (sub === "run" && readDispatch(cwd).stopping) break;
      try {
        const r = await lockedTick(cwd, config, deps);
        console.log(`org tick: started ${r.started.length}, finished ${r.finished.length}, blocked ${r.blocked.length}${r.escalated.length ? `, escalated ${r.escalated.join(", ")}` : ""}`);
        for (const b of r.blocked) console.log(`  blocked ${b.item ?? `${b.role} inbox`}: ${b.reason}`);
      } catch (e) {
        console.error(`saw: ${(e as Error).message}`);
        return 1;
      }
      if (n + 1 < max) await sleep(seconds * 1000);
    }
    return 0;
  }
  console.error(`saw: usage:\n${ORG_DISPATCH_USAGE}`);
  return 1;
}

