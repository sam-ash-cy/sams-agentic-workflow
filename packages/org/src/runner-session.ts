// The session runner (plan 03 step 5): a headless `claude -p` in this checkout, started in
// the background so saw org tick returns at once. Its JSON output goes to a file under
// .saw/org/runs/; status reads the pid and that file. The worktree runner reuses this with
// its own checkout. Both use the argv autopilot uses (cli/src/headless.ts).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderAssignment, runnerEnv, type Assignment } from "./assignment";
import { claudeArgv, parseSession } from "./core";
import type { Handle, RunResult, RunState, Runner } from "./runner";

export const runsDir = (cwd: string): string => join(cwd, ".saw", "org", "runs");

const alive = (pid: number | undefined): boolean => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const claudeOnPath = (): boolean => {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["claude"], { stdio: "ignore", timeout: 5000 });
  return r.status === 0;
};

export interface HeadlessOptions {
  id: string;
  cwd: string;
  enabled: boolean;
  base?: string;
  // Where the agent runs: this checkout, or one prepared for the item (worktree runner).
  prepare?: (a: Assignment) => string;
  // Injected in tests; the real one checks for claude on PATH.
  hasClaude?: () => boolean;
}

export function headlessRunner(o: HeadlessOptions): Runner {
  return {
    id: o.id,
    available: async () => o.enabled && (o.hasClaude ?? claudeOnPath)(),
    async start(a, handleId) {
      const where = o.prepare ? o.prepare(a) : o.cwd;
      mkdirSync(runsDir(o.cwd), { recursive: true });
      const out = join(runsDir(o.cwd), `${handleId}.json`);
      const argv = claudeArgv(crypto.randomUUID(), a.budgetUsd > 0 ? a.budgetUsd : 5, false, o.base ?? "main");
      // Bun.spawn resolves the claude.cmd shim on Windows without a shell (the argv holds
      // parentheses a shell would read); the prompt goes on stdin, as autopilot does.
      const child = Bun.spawn(argv, { cwd: where, env: { ...process.env, ...runnerEnv(a) }, stdin: Buffer.from(renderAssignment(a)), stdout: Bun.file(out), stderr: "ignore" });
      child.unref();
      return { id: handleId, runner: o.id, role: a.role, item: a.item.id, started: new Date().toISOString(), pid: child.pid, out, cwd: where };
    },
    async status(h): Promise<RunState> {
      if (alive(h.pid)) return "running";
      const r = h.out && existsSync(h.out) ? parseSession(0, readFileSync(h.out, "utf8")) : undefined;
      return r && !r.is_error ? "done" : "crashed";
    },
    async stop(h) {
      if (!alive(h.pid)) return;
      try {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(h.pid), "/t", "/f"], { stdio: "ignore", timeout: 10_000 });
        else process.kill(-h.pid!, "SIGTERM");
      } catch {
        // Already gone.
      }
    },
    async collect(h): Promise<RunResult> {
      const r = h.out && existsSync(h.out) ? parseSession(0, readFileSync(h.out, "utf8")) : undefined;
      if (!r) return { exit: "crashed", usd: 0, tokens: 0, text: "no output" };
      return { exit: r.is_error ? "crashed" : "done", usd: r.cost_usd, tokens: 0, text: r.text.slice(0, 2000) };
    },
  };
}
