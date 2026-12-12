// Plan 15 Part J: an ADR whose Status is completed, superseded or rejected is locked. saw
// guard denies edits to it, except to its header links (Status, Amended by, Superseded
// by); a change is a new ADR that amends or supersedes it. The owner can open one ADR for
// the open task with `saw adr unlock <n>` (approved in Claude Code's prompt).

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ownerTerminal, type OwnerContext } from "./signed-review";
import { keyedDigest, sameDigest } from "./signing-key";
import { currentTask } from "./task";

const ADR_FILE = /(?:^|[\\/])docs[\\/]decisions[\\/](\d{4})-[^\\/]*\.md$/i;
const LOCKED = /^- Status:\s*\**\s*(completed|superseded|rejected)\b/im;
// The header lines a locked ADR may still change.
const HEADER = /^- (Status|Amended by|Superseded by):/i;

const unlockFile = (cwd: string): string => join(cwd, ".saw", "adr-unlocks.jsonl");
const payload = (n: number, task: string, at: string): string => JSON.stringify(["adr-unlock", n, task, at]);

export function adrUnlock(cwd: string, raw: string, ctx: OwnerContext): number {
  const notOwner = ownerTerminal(ctx, `unlock an ADR (saw adr unlock ${raw})`);
  if (notOwner) throw new Error(notOwner);
  if (!/^\d{1,4}$/.test(raw)) throw new Error("usage: saw adr unlock <n> (the ADR's number)");
  const task = currentTask(cwd);
  if (!task) throw new Error("no open task: an unlock lasts for one task; start one first");
  const n = Number(raw);
  const at = new Date().toISOString();
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  appendFileSync(unlockFile(cwd), JSON.stringify({ n, task: task.started, at, sig: keyedDigest(payload(n, task.started, at), true)! }) + "\n");
  return n;
}

function unlocked(cwd: string, n: number): boolean {
  const task = currentTask(cwd);
  if (!task || !existsSync(unlockFile(cwd))) return false;
  return readFileSync(unlockFile(cwd), "utf8").split("\n").some((line) => {
    try {
      const u = JSON.parse(line) as { n: number; task: string; at: string; sig: string };
      return u.n === n && u.task === task.started && sameDigest(u.sig, keyedDigest(payload(u.n, u.task, u.at), false));
    } catch {
      return false;
    }
  });
}

interface EditInput {
  file_path?: unknown;
  content?: unknown;
  old_string?: unknown;
  new_string?: unknown;
  replace_all?: unknown;
  edits?: unknown;
}

// The file's text after the edit, or undefined when it can't be worked out.
function after(current: string, tool: string, t: EditInput): string | undefined {
  if (tool === "Write") return typeof t.content === "string" ? t.content : undefined;
  const edits = tool === "MultiEdit" && Array.isArray(t.edits) ? (t.edits as EditInput[]) : [t];
  let text = current;
  for (const e of edits) {
    if (typeof e.old_string !== "string" || typeof e.new_string !== "string" || !text.includes(e.old_string)) return undefined;
    text = e.replace_all === true ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string as string);
  }
  return text;
}

const body = (text: string): string => text.replace(/\r\n/g, "\n").split("\n").filter((l) => !HEADER.test(l)).join("\n").trim();

// saw guard: the deny reason for an edit to a locked ADR, or undefined.
export function adrLockGuard(cwd: string, tool: string, t: EditInput | undefined): string | undefined {
  if (!t || typeof t.file_path !== "string" || !["Edit", "Write", "MultiEdit"].includes(tool)) return undefined;
  const file = resolve(cwd, t.file_path);
  const rel = relative(cwd, file);
  const m = ADR_FILE.exec(rel.startsWith("..") || isAbsolute(rel) ? file : rel);
  if (!m || !existsSync(file)) return undefined;
  const current = readFileSync(file, "utf8");
  const status = LOCKED.exec(current)?.[1]?.toLowerCase();
  if (!status) return undefined;
  const n = Number(m[1]);
  const next = after(current, tool, t);
  if (next !== undefined && body(next) === body(current)) return undefined;
  if (unlocked(cwd, n)) return undefined;
  return `ADR ${m[1]} is ${status}, so it is locked: only its Status, Amended by and Superseded by lines may change. Write a new ADR that amends or supersedes it, and link it from this one's header. override: saw adr unlock ${n} (you approve it)`;
}
