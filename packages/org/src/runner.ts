// The runner interface (plan 03 step 3): how the dispatcher starts, watches, stops and
// collects one agent run. Handles are plain JSON, kept in .saw/org/dispatch.json, so a
// later saw org tick (another process) can pick them up.

import type { Assignment } from "./assignment";

export type RunState = "running" | "done" | "crashed";

export interface Handle {
  id: string;
  runner: string;
  role: string;
  item?: string;
  started: string;
  // Runner-specific: a pid, an output file, a worktree path.
  pid?: number;
  out?: string;
  cwd?: string;
}

export interface RunResult {
  exit: "done" | "crashed" | "stopped";
  usd: number;
  tokens: number;
  text: string;
}

export interface Runner {
  id: string;
  available(): Promise<boolean>;
  start(a: Assignment, handleId: string): Promise<Handle>;
  status(h: Handle): Promise<RunState>;
  stop(h: Handle): Promise<void>;
  collect(h: Handle): Promise<RunResult>;
}

// A runner for tests: act runs at start (it may move the item, post messages...) and
// decides how the run ends. Nothing is spawned.
export function fakeRunner(act: (a: Assignment) => { state: "done" | "crashed"; usd?: number } | void, id = "fake"): Runner & { started: Assignment[]; stopped: string[] } {
  const ends = new Map<string, { state: RunState; usd: number }>();
  const started: Assignment[] = [];
  const stopped: string[] = [];
  return {
    id,
    started,
    stopped,
    available: async () => true,
    async start(a, handleId) {
      started.push(a);
      const r = act(a) ?? { state: "done" as const };
      ends.set(handleId, { state: r.state, usd: r.usd ?? 0 });
      return { id: handleId, runner: id, role: a.role, item: a.item.id, started: new Date().toISOString() };
    },
    // A handle this fake didn't start (another process) still runs.
    status: async (h) => ends.get(h.id)?.state ?? "running",
    async stop(h) {
      stopped.push(h.id);
      ends.set(h.id, { state: "done", usd: ends.get(h.id)?.usd ?? 0 });
    },
    async collect(h) {
      const e = ends.get(h.id);
      return { exit: stopped.includes(h.id) ? "stopped" : e?.state === "crashed" ? "crashed" : "done", usd: e?.usd ?? 0, tokens: 0, text: "" };
    },
  };
}
