// D32, trail.mode = "hard": code is located with trail first. saw guard denies raw
// grep/rg/cat/sed -n/head/tail on source files until a trail (or graft) call has run
// in the open task. Plan 14 WP9: hard applies only while trail is installed and its
// index is fresh (the cached state below); otherwise the mode is soft, so an agent is
// never locked out of grep, and SessionStart asks once to set trail up.
// Non-code files (docs, configs) and output filters (`git diff | grep x`) are exempt.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onPath } from "./config";
import type { Table } from "./defaults";
import { currentTask, isSawProject } from "./task";

export const trailMode = (config: Table): "soft" | "hard" => (((config.trail ?? {}) as { mode?: string }).mode === "hard" ? "hard" : "soft");

export const TRAIL_INSTALL = "bun add -g @trailhq/trail-code";
export const TRAIL_INIT = "trail init --agents claude";

// Trail's CLI (graft-init skill): `trail init --agents claude` builds the index in graft/
// and wires Claude Code; `trail build` rebuilds it; `trail build --check` exits 1 when
// the index has drifted from the code. (`trail check` is a different command: learnings.)
export type TrailExec = (args: string[], cwd: string, timeoutMs?: number) => { code: number | null; out: string };
export const execTrail: TrailExec = (args, cwd, timeoutMs = 120_000) => {
  // Windows: a trail.cmd shim only runs through the shell. The arguments are saw's own
  // constants (never user input), so the shell adds no injection path.
  const r = spawnSync("trail", args, { cwd, encoding: "utf8", timeout: timeoutMs, shell: process.platform === "win32" });
  return { code: r.error ? null : r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

export interface TrailState {
  installed: boolean;
  // graft is on PATH but trail isn't: the old install, to migrate.
  graftOnly: boolean;
  version?: string;
  indexed: boolean;
  // undefined: not checked or the check didn't answer (timeout, crash).
  fresh?: boolean;
  at?: string;
}

// SAW_NO_TRAIL=1 (the test preload) keeps a real trail on the machine out of the suite.
const skipTrail = (): boolean => process.env.SAW_NO_TRAIL === "1";

export function trailState(cwd: string, opts: { found?: (name: string) => boolean; exec?: TrailExec; checkFresh?: boolean } = {}): TrailState {
  const found = opts.found ?? onPath;
  const exec = opts.exec ?? execTrail;
  const installed = !skipTrail() && found("trail");
  const state: TrailState = { installed, graftOnly: !installed && !skipTrail() && found("graft"), indexed: existsSync(join(cwd, "graft")), at: new Date().toISOString() };
  if (!installed) return state;
  const v = exec(["--version"], cwd, 5_000);
  if (v.code === 0 && v.out) state.version = v.out.split("\n")[0];
  if (state.indexed && opts.checkFresh !== false) {
    const c = exec(["build", "--check"], cwd, 20_000);
    state.fresh = c.code === 0 ? true : c.code === 1 ? false : undefined;
  }
  return state;
}

// The last state SessionStart, task start or doctor saw, so the guard never runs trail.
const stateFile = (cwd: string): string => join(cwd, ".saw", "trail-state.json");

export function saveTrailState(cwd: string, state: TrailState): void {
  if (!existsSync(join(cwd, ".saw")) && !isSawProject(cwd)) return;
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(stateFile(cwd), JSON.stringify(state) + "\n");
}

export function readTrailState(cwd: string): TrailState | undefined {
  try {
    return JSON.parse(readFileSync(stateFile(cwd), "utf8")) as TrailState;
  } catch {
    return undefined;
  }
}

export const trailReady = (s: TrailState | undefined): boolean => !!s && s.installed && s.indexed && s.fresh === true;

// 9.4: the configured mode, demoted to soft unless the last seen state is ready.
export function effectiveTrailMode(config: Table, cwd: string, state: TrailState | undefined = readTrailState(cwd)): "soft" | "hard" {
  return trailMode(config) === "hard" && trailReady(state) ? "hard" : "soft";
}

// 9.3: one line asking to set trail up before the task, or undefined when it's ready.
// Only when the owner wants trail (trail.mode = "hard", the v2 default).
export function trailSetupLine(config: Table, state: TrailState): string | undefined {
  if (trailMode(config) !== "hard" || trailReady(state)) return undefined;
  if (!state.installed) {
    const bin = process.platform === "win32" ? "%USERPROFILE%\\.bun\\bin" : "~/.bun/bin";
    const old = state.graftOnly ? " graft is installed but trail replaces it;" : "";
    return `trail isn't installed, so code lookups read whole files.${old} Before starting the task, ask the owner to install it (\`${TRAIL_INSTALL}\`, ${bin} on PATH), then run \`${TRAIL_INIT}\` here.`;
  }
  if (!state.indexed) return `trail has no index in this repo. Before starting the task, run \`${TRAIL_INIT}\` (or \`saw doctor --fix\`).`;
  if (state.fresh === false) return "the trail index is stale. Before starting the task, run `trail build` (or `saw doctor --fix`).";
  return undefined;
}

// 9.6 and doctor --fix: build a missing index, rebuild a stale one. Returns what ran.
export function repairTrail(cwd: string, state: TrailState, exec: TrailExec = execTrail): { ran?: string; ok: boolean; out: string } {
  if (!state.installed) return { ok: false, out: `trail isn't installed: ask the owner, then \`${TRAIL_INSTALL}\`` };
  if (!state.indexed) {
    const r = exec(["init", "--agents", "claude"], cwd, 300_000);
    return { ran: TRAIL_INIT, ok: r.code === 0, out: r.out };
  }
  if (state.fresh === false) {
    const r = exec(["build"], cwd, 300_000);
    return { ran: "trail build", ok: r.code === 0, out: r.out };
  }
  return { ok: true, out: "" };
}

// The open task's trail marker: the task's start time once a trail call ran in it.
const marker = (cwd: string): string => join(cwd, ".saw", "trail.json");

export function noteTrailCall(cwd: string): void {
  const task = currentTask(cwd);
  if (!task) return;
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(marker(cwd), JSON.stringify({ task: task.started }) + "\n");
}

export function trailRan(cwd: string, started: string): boolean {
  if (!existsSync(marker(cwd))) return false;
  try {
    return (JSON.parse(readFileSync(marker(cwd), "utf8")) as { task?: string }).task === started;
  } catch {
    return false;
  }
}

// Source files trail indexes; anything else (md, json, toml, yaml, lock, txt...) is exempt.
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|vue|svelte|scala|dart|lua|ex|exs|sh|ps1)$/i;
const TRAIL_CALL = /^(\S*[\\/])?(trail|graft)(\.exe|\.cmd)?\s/;
const READERS = /^(grep|egrep|rg|cat|head|tail|sed|less|more|awk|find)$/;

// A segment's verdict: "trail" (a trail call), "deny" (a raw read of source), or undefined.
function segmentKind(segment: string, first: boolean): "trail" | "deny" | undefined {
  const words = segment.trim().split(/\s+/);
  if (TRAIL_CALL.test(segment.trim() + " ")) return "trail";
  const cmd = words[0] ?? "";
  if (!READERS.test(cmd)) return undefined;
  // `sed` only as a reader (-n), not as a filter or an editor.
  if (cmd === "sed" && !words.includes("-n")) return undefined;
  const args = words.slice(1).filter((w) => !w.startsWith("-"));
  const paths = cmd === "grep" || cmd === "egrep" || cmd === "rg" ? args.slice(1) : cmd === "sed" || cmd === "awk" ? args.slice(1) : args;
  if (paths.some((p) => CODE.test(p))) return "deny";
  // grep -r / rg over a directory (or the whole tree) searches source; a pipe's later
  // stages only filter the output before them.
  if (!first) return undefined;
  if (cmd === "rg" || ((cmd === "grep" || cmd === "egrep") && words.some((w) => /^-\w*[rR]/.test(w) || w === "--recursive"))) {
    return paths.every((p) => /\.\w+$/.test(p) && !CODE.test(p)) && paths.length ? undefined : "deny";
  }
  return undefined;
}

export function trailGuard(config: Table, input: { tool_name?: string; tool_input?: unknown }, cwd: string): { decision: "deny"; reason: string } | undefined {
  if (trailMode(config) !== "hard" || !((config.features ?? {}) as Record<string, boolean>).trail) return undefined;
  const task = currentTask(cwd);
  if (!task) return undefined;
  const t = (input.tool_input ?? {}) as Record<string, unknown>;
  let raw = false;
  if (input.tool_name === "Bash" && typeof t.command === "string") {
    const bare = t.command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "Q");
    for (const chain of bare.split(/\s*(?:&&|\|\||;|\n)\s*/)) {
      const stages = chain.split(/\s*\|\s*/);
      for (const [i, stage] of stages.entries()) {
        const kind = segmentKind(stage, i === 0);
        if (kind === "trail") {
          noteTrailCall(cwd);
          return undefined;
        }
        if (kind === "deny") raw = true;
      }
    }
  } else if (input.tool_name === "Grep") {
    const scope = [t.glob, t.path, t.type].filter((v): v is string => typeof v === "string");
    const docsOnly = scope.length > 0 && scope.every((s) => !CODE.test(s) && (/\.\w+\}?$/.test(s) || /^(md|json|toml|yaml|yml|txt)$/.test(s)));
    raw = !docsOnly;
  }
  // Trail calls are still noted above (metrics, 9.8); only the deny waits for a ready index.
  if (!raw || trailRan(cwd, task.started) || effectiveTrailMode(config, cwd) !== "hard") return undefined;
  return {
    decision: "deny",
    reason: "trail.mode hard: find code with trail first (`trail ask \"<task>\"`, `trail skeleton <file>`, `trail grep \"<regex>\"`), then grep or read the exact lines. Docs and config files are exempt",
  };
}

// 9.8: average tokens per finished task with and without a trail call, so the saving is
// shown, not assumed. Undefined until both sides have a task with a token count.
export function trailSaving(metrics: { tokens?: number; trail?: boolean }[]): string | undefined {
  const avg = (xs: number[]): number => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  const counted = metrics.filter((m) => m.tokens !== undefined && m.trail !== undefined);
  const withT = counted.filter((m) => m.trail).map((m) => m.tokens!);
  const without = counted.filter((m) => !m.trail).map((m) => m.tokens!);
  if (!withT.length || !without.length) return undefined;
  return `tokens per task: ${avg(withT)} with trail (${withT.length}) vs ${avg(without)} without (${without.length})`;
}
