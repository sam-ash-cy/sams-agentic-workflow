// context.force_at (plan 15 Part I, from the context-guard mod): when a session's context
// reaches this share of the window, saw guard holds edits and tool work until the user
// runs /compact or /clear, or lets it carry on once with `saw context continue`. Reads,
// saw commands and handoff notes stay allowed. A hook can't run /compact itself.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "./defaults";
import { readIfExists } from "./fs";
import { ownerTerminal, type OwnerContext } from "./signed-review";
import { keyedDigest, sameDigest } from "./signing-key";

interface Hold {
  at: string;
  share: number;
}

const holdPath = (cwd: string): string => join(cwd, ".saw", "context-hold.json");
const continuePath = (cwd: string): string => join(cwd, ".saw", "context-continue.json");
const payload = (at: string): string => JSON.stringify(["context-continue", at]);

export const forceAt = (config: Table): number => Number(((config.context ?? {}) as { force_at?: number }).force_at ?? 0);

function readHolds(cwd: string): Record<string, Hold> {
  try {
    const v = JSON.parse(readIfExists(holdPath(cwd)) ?? "{}") as Record<string, Hold>;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function writeHolds(cwd: string, holds: Record<string, Hold>): void {
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(holdPath(cwd), JSON.stringify(holds) + "\n");
}

// From the UserPromptSubmit hook: the message when a hold starts, else undefined.
export function updateHold(cwd: string, config: Table, session: string, share: number, now = new Date()): string | undefined {
  const force = forceAt(config);
  const holds = readHolds(cwd);
  if (force > 0 && share >= force) {
    if (holds[session]) return undefined;
    holds[session] = { at: now.toISOString(), share };
    writeHolds(cwd, holds);
    return `Context is ${Math.round(share * 100)}% full (context.force_at ${force}). saw holds new edits and tool work in this session. Finish the step you are on, write a handoff if one is needed (prompts/handoff.md), then ask the user to /compact (saw keeps the task) or /clear. The user can carry on once with \`saw context continue\`.`;
  }
  if (holds[session]) {
    delete holds[session];
    writeHolds(cwd, holds);
  }
  return undefined;
}

// saw context continue: owner only.
export function recordContinue(cwd: string, ctx: OwnerContext): void {
  const notOwner = ownerTerminal(ctx, "lift the context hold (saw context continue)");
  if (notOwner) throw new Error(notOwner);
  const at = new Date().toISOString();
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(continuePath(cwd), JSON.stringify({ at, sig: keyedDigest(payload(at), true)! }) + "\n");
}

function continuedSince(cwd: string, since: string): boolean {
  try {
    const c = JSON.parse(readFileSync(continuePath(cwd), "utf8")) as { at: string; sig: string };
    return c.at >= since && sameDigest(c.sig, keyedDigest(payload(c.at), false));
  } catch {
    return false;
  }
}

const HELD_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell", "Agent", "Task"];
// saw itself, and git's read-only views, on their own.
const ALLOWED_SHELL = /^\s*(?:\S*[\\/])?(?:saw(?:\.cmd|\.exe)?"?|bun\s+\S*main\.ts|git\s+(?:status|diff|log|show)\b)[^;&|<>`$]*$/;
const HANDOFF = /(^|[\\/])handoff[^\\/]*\.md$/i;

// saw guard: the deny reason while this session is held, or undefined.
export function holdGuard(cwd: string, config: Table, input: { session_id?: string; tool_name?: string; tool_input?: { command?: unknown; file_path?: unknown } }): string | undefined {
  if (forceAt(config) <= 0 || !input.session_id || !HELD_TOOLS.includes(input.tool_name ?? "")) return undefined;
  const hold = readHolds(cwd)[input.session_id];
  if (!hold || continuedSince(cwd, hold.at)) return undefined;
  const t = input.tool_input ?? {};
  if (typeof t.command === "string" && ALLOWED_SHELL.test(t.command)) return undefined;
  if (typeof t.file_path === "string" && HANDOFF.test(t.file_path)) return undefined;
  return `context is ${Math.round(hold.share * 100)}% full (context.force_at ${forceAt(config)}): saw holds edits and tool work in this session. Write a handoff if one is needed, then ask the user to /compact (saw keeps the task) or /clear. override: saw context continue (you approve it), or context.force_at in ~/.saw/config.toml or workflow.local.toml`;
}
