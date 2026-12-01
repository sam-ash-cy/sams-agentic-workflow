// routing.mode = "hard" (with features.verify_hook): in a saw project, saw guard
// denies edits to files in the repo until a task is open. Routing is the one
// step everything else (tests-first, reviews, budgets, the verify gate) hangs on.

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Table } from "./defaults";
import { currentTask, isSawProject, openProvisional, staleMessage, staleTask } from "./task";

export const routingMode = (config: Table): "soft" | "hard" => (((config.routing ?? {}) as { mode?: string }).mode === "hard" ? "hard" : "soft");

// saw's own state, Claude's config, and plan files are never the work being routed.
const EXEMPT = /^(\.saw|\.claude)(\/|$)|^plans\/[^/]+\.md$/;

export function routingEdit(config: Table, filePath: string | undefined, cwd: string, sessionId?: string): { decision: "deny"; reason: string } | undefined {
  if (!filePath || routingMode(config) !== "hard") return undefined;
  if (!((config.features ?? {}) as Record<string, boolean>).verify_hook || !isSawProject(cwd)) return undefined;
  const rel = relative(resolve(cwd), resolve(cwd, filePath));
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  if (EXEMPT.test(rel.split(sep).join("/"))) return undefined;
  // The open task is another session's: pick it up or close it before editing under it.
  const stale = staleTask(cwd, sessionId);
  if (stale) return { decision: "deny", reason: `routing: ${staleMessage(stale)}, then edit ${rel} (or set routing.mode soft)` };
  if (currentTask(cwd)) return undefined;
  return openForWork(cwd, `edit ${rel}`);
}

// No task open: open a provisional standard / feature one and let the call through,
// rather than denying it (the agent retiers it; commits stay held until then). Only if
// that fails is the call denied, naming the way out.
function openForWork(cwd: string, what: string): { decision: "deny"; reason: string } | undefined {
  try {
    openProvisional(cwd, "standard", "feature");
    return undefined;
  } catch {
    return { decision: "deny", reason: `routing: no task is open and one couldn't be opened. Run \`saw task start --tier <t> --playbook <p>\` (or \`saw task adhoc\`), then ${what} (or set routing.mode soft)` };
  }
}

// Shell commands that change files: a redirect into a file (not a descriptor or
// /dev/null), tee, sed -i, mv, rm, git apply. Quoted text is data, so it is blanked
// first ("a > b" in an echo is not a redirect).
const WRITE_SHAPED = [
  /(^|[^\d&<>-])\d?>>?\s*(?!&|\/dev\/null\b)[^\s&|;]/,
  /(^|[;&|(]\s*)(tee|mv|rm|rmdir|truncate)\b/,
  /(^|[;&|(]\s*)sed\s+(-[a-zA-Z]*i|--in-place)/,
  /(^|[;&|(]\s*)git\s+apply\b/,
];

export function writeShaped(command: string): boolean {
  const bare = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "Q").trim();
  return WRITE_SHAPED.some((re) => re.test(bare));
}

// routing.mode hard: write-shaped Bash needs an open task, like an edit does.
export function routingBash(config: Table, command: string, cwd: string, sessionId?: string): { decision: "deny"; reason: string } | undefined {
  if (routingMode(config) !== "hard" || !writeShaped(command)) return undefined;
  if (!((config.features ?? {}) as Record<string, boolean>).verify_hook || !isSawProject(cwd)) return undefined;
  const stale = staleTask(cwd, sessionId);
  if (stale) return { decision: "deny", reason: `routing: ${staleMessage(stale)}, then run it (or set routing.mode soft)` };
  if (currentTask(cwd)) return undefined;
  return openForWork(cwd, "run it");
}
