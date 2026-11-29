// D32, trail.mode = "hard": code is located with trail first. saw guard denies raw
// grep/rg/cat/sed -n/head/tail on source files until a trail (or graft) call has run
// in the open task, and while trail isn't on PATH every prompt carries the fix.
// Non-code files (docs, configs) and output filters (`git diff | grep x`) are exempt.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onPath } from "./config";
import type { Table } from "./defaults";
import { currentTask } from "./task";

export const trailMode = (config: Table): "soft" | "hard" => (((config.trail ?? {}) as { mode?: string }).mode === "hard" ? "hard" : "soft");

const INSTALL = "bun add -g @trailhq/trail-code";

// The repeated warning (D34's one exception): no per-session state on purpose.
export function trailWarning(config: Table, found: (name: string) => boolean = onPath): string | undefined {
  if (trailMode(config) !== "hard" || found("trail") || found("graft")) return undefined;
  const bin = process.platform === "win32" ? "%USERPROFILE%\\.bun\\bin" : "~/.bun/bin";
  return `trail isn't on PATH for this session, so code lookups fall back to reading whole files. Fix: \`${INSTALL}\`, add ${bin} to PATH, restart the session, then run \`trail init --agents claude\` in the repo (\`saw doctor --fix\` checks it).`;
}

// The open task's trail marker: the task's start time once a trail call ran in it.
const marker = (cwd: string): string => join(cwd, ".saw", "trail.json");

export function noteTrailCall(cwd: string): void {
  const task = currentTask(cwd);
  if (!task) return;
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(marker(cwd), JSON.stringify({ task: task.started }) + "\n");
}

function trailRan(cwd: string, started: string): boolean {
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
  if (!raw || trailRan(cwd, task.started)) return undefined;
  return {
    decision: "deny",
    reason: "trail.mode hard: find code with trail first (`trail ask \"<task>\"`, `trail skeleton <file>`, `trail grep \"<regex>\"`), then grep or read the exact lines. Docs and config files are exempt",
  };
}
