// Plan 15 Part J: an ADR whose Status is completed, superseded or rejected is locked. saw
// guard denies edits to it, except to its header links (Status, Amended by, Superseded
// by); a change is a new ADR that amends or supersedes it. The owner can open one ADR for
// the open task with `saw adr unlock <n>` (approved in Claude Code's prompt).

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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

// The ADR as committed at HEAD, or undefined (new file, no repo).
function committed(file: string): string | undefined {
  const r = spawnSync("git", ["show", `HEAD:./${basename(file)}`], { cwd: dirname(file), encoding: "utf8", timeout: 10000, windowsHide: true });
  return r.status === 0 ? r.stdout : undefined;
}

// The locked Status of an ADR, judged from the working copy and from HEAD: an edit that
// first moves the Status off a locked value doesn't open the file.
function lockedStatus(file: string): string | undefined {
  const current = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  const head = committed(file);
  return (LOCKED.exec(current ?? "")?.[1] ?? LOCKED.exec(head ?? "")?.[1])?.toLowerCase();
}

const lockedReason = (num: string, status: string): string =>
  `ADR ${num} is ${status}, so it is locked: only its Status (to another locked value), Amended by and Superseded by lines may change. Write a new ADR that amends or supersedes it, and link it from this one's header. override: saw adr unlock ${Number(num)} (you approve it)`;

const adrMatch = (cwd: string, path: string): { file: string; num: string } | undefined => {
  const file = resolve(cwd, path);
  const rel = relative(cwd, file);
  const m = ADR_FILE.exec(rel.startsWith("..") || isAbsolute(rel) ? file : rel);
  return m ? { file, num: m[1]! } : undefined;
};

// saw guard: the deny reason for an edit to a locked ADR, or undefined.
export function adrLockGuard(cwd: string, tool: string, t: EditInput | undefined): string | undefined {
  if (!t || typeof t.file_path !== "string" || !["Edit", "Write", "MultiEdit"].includes(tool)) return undefined;
  const adr = adrMatch(cwd, t.file_path);
  if (!adr) return undefined;
  const status = lockedStatus(adr.file);
  if (!status) return undefined;
  const current = existsSync(adr.file) ? readFileSync(adr.file, "utf8") : "";
  const next = after(current, tool, t);
  // Header links may change, and the Status only to another locked value.
  if (next !== undefined && LOCKED.test(next) && body(next) === body(committed(adr.file) ?? current) && body(next) === body(current)) return undefined;
  if (unlocked(cwd, Number(adr.num))) return undefined;
  return lockedReason(adr.num, status);
}

// A shell command that writes, moves or deletes files (sed -i, redirects, tee, Set-Content ...).
const SHELL_WRITE = /(?:\bsed\b[^|;&]*\s-[a-zA-Z]*i|\bperl\b[^|;&]*\s-[a-zA-Z]*i|\btee\b|>|\b(?:Set-Content|Add-Content|Out-File|Clear-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|sc|ac|mv|cp|rm|del|move|copy|ren|truncate|dd|ed|ex|install|patch|git\s+(?:checkout|restore|apply|mv|rm)|python3?|py|node|bun|deno|ruby|php|pwsh|powershell)\b)/i;
const SHELL_ADR = /((?:[^\s'"`<>|;&()]*[\\/])?docs[\\/]decisions[\\/][^\s'"`<>|;&()]*)/gi;

// saw guard: the deny reason for a shell command that writes a locked ADR, or undefined.
export function adrShellGuard(cwd: string, command: string): string | undefined {
  if (!SHELL_WRITE.test(command)) return undefined;
  for (const m of command.matchAll(SHELL_ADR)) {
    // A PowerShell path (docs\decisions\...) is a path on macOS and Linux too.
    const token = m[1]!.replace(/\\/g, "/");
    const files = /[*?[]/.test(token) || !/\.md$/i.test(token) ? adrsIn(cwd, token) : [token];
    for (const f of files) {
      const adr = adrMatch(cwd, f);
      if (!adr) continue;
      const status = lockedStatus(adr.file);
      if (status && !unlocked(cwd, Number(adr.num))) return lockedReason(adr.num, status);
    }
  }
  return undefined;
}

// The ADR files a glob or folder token could reach: every one in its folder.
function adrsIn(cwd: string, token: string): string[] {
  const dir = resolve(cwd, token.replace(/[\\/][^\\/]*[*?[][\s\S]*$/, "").replace(/[\\/]+$/, ""));
  try {
    return readdirSync(dir).filter((n) => /^\d{4}-.*\.md$/i.test(n)).map((n) => join(dir, n));
  } catch {
    return [];
  }
}
