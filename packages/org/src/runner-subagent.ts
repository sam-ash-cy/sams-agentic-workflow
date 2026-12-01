// The subagent runner (plan 03 step 5). The CLI can't launch an Agent-tool subagent, so
// start queues a request in .saw/org/subagents.json for the current Claude Code session to
// pick up (the hook context surfaces it); subagentStopped, called when the matching
// SubagentStop arrives, records how the run ended.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderAssignment, type Assignment } from "./assignment";
import { withLock, writeJsonAtomic } from "./core";
import type { Handle, RunResult, Runner } from "./runner";

interface Request {
  handle: string;
  role: string;
  item: string;
  prompt: string;
  ended?: { ok: boolean; usd: number; at: string };
}

const file = (cwd: string): string => join(cwd, ".saw", "org", "subagents.json");

function read(cwd: string): Request[] {
  try {
    return existsSync(file(cwd)) ? (JSON.parse(readFileSync(file(cwd), "utf8")) as Request[]) : [];
  } catch {
    return [];
  }
}

function update(cwd: string, fn: (rs: Request[]) => Request[]): void {
  mkdirSync(join(cwd, ".saw", "org"), { recursive: true });
  withLock(file(cwd), () => writeJsonAtomic(file(cwd), fn(read(cwd))));
}

// The requests waiting for the session to spawn (what the hook context shows).
export const pendingSubagents = (cwd: string): Request[] => read(cwd).filter((r) => !r.ended);

export function subagentStopped(cwd: string, handle: string, ok: boolean, usd = 0, now = new Date()): boolean {
  let found = false;
  update(cwd, (rs) => rs.map((r) => {
    if (r.handle !== handle || r.ended) return r;
    found = true;
    return { ...r, ended: { ok, usd, at: now.toISOString() } };
  }));
  return found;
}

export function subagentRunner(cwd: string, enabled: boolean): Runner {
  const ended = (h: Handle): Request["ended"] => read(cwd).find((r) => r.handle === h.id)?.ended;
  return {
    id: "subagent",
    available: async () => enabled,
    async start(a: Assignment, handleId: string) {
      update(cwd, (rs) => [...rs, { handle: handleId, role: a.role, item: a.item.id, prompt: renderAssignment(a) }]);
      return { id: handleId, runner: "subagent", role: a.role, item: a.item.id, started: new Date().toISOString() };
    },
    async status(h) {
      const e = ended(h);
      return !e ? "running" : e.ok ? "done" : "crashed";
    },
    async stop(h) {
      // A request not yet spawned is withdrawn; a running subagent ends at its next stop.
      update(cwd, (rs) => rs.map((r) => (r.handle === h.id && !r.ended ? { ...r, ended: { ok: true, usd: 0, at: new Date().toISOString() } } : r)));
    },
    async collect(h): Promise<RunResult> {
      const e = ended(h);
      update(cwd, (rs) => rs.filter((r) => r.handle !== h.id));
      return { exit: !e ? "stopped" : e.ok ? "done" : "crashed", usd: e?.usd ?? 0, tokens: 0, text: "" };
    },
  };
}
