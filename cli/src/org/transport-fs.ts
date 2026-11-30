// The bus transports (plan 02) share one interface: append, read and sync. Every
// transport keeps its working copy on the local file system (.saw/org/threads/, one
// append-only JSONL file per thread); git and github exchange that copy with a remote
// on sync. fs is the default and syncs with nothing.

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { withLock, writeJsonAtomic } from "./board";
import { isTime, THREAD_ID } from "./records";

export { THREAD_ID } from "./records";

export type BusRecord = Record<string, unknown>;

export interface SyncOptions {
  // Push (git) or post (github) even when autonomy says ask: the human typed --push / --post.
  publish?: boolean;
  // Runs after the remote is merged in and before anything is committed or posted
  // (retention pruning, so a pruned thread isn't published again).
  beforeCommit?: () => void;
}

export interface SyncResult {
  ok: boolean;
  pulled: number;
  pushed: number;
  notes: string[];
}

export interface Transport {
  name: "fs" | "git" | "github";
  append(thread: string, record: BusRecord): void;
  // The thread's records, deduplicated, oldest first (ts, then id).
  read(thread: string): BusRecord[];
  threads(): string[];
  sync(opts?: SyncOptions): SyncResult;
}

export const orgDir = (cwd: string): string => join(cwd, ".saw", "org");
export const threadsDir = (cwd: string): string => join(orgDir(cwd), "threads");
export const threadPath = (cwd: string, thread: string): string => {
  if (!THREAD_ID.test(thread)) throw new Error(`"${thread}" isn't a thread id`);
  return join(threadsDir(cwd), `${thread}.jsonl`);
};

// A message is keyed by its id, an ack by the message it acks and who acked it.
export const recordKey = (r: BusRecord): string | undefined =>
  typeof r.id === "string" ? `m:${r.id}` : typeof r.ack === "string" && typeof r.by === "string" ? `a:${r.ack}:${r.by}` : undefined;

const order = (a: BusRecord, b: BusRecord): number =>
  String(a.ts ?? "").localeCompare(String(b.ts ?? "")) || (recordKey(a) ?? "").localeCompare(recordKey(b) ?? "");

export function parseLines(text: string): BusRecord[] {
  const out: BusRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as unknown;
      if (r && typeof r === "object" && !Array.isArray(r) && recordKey(r as BusRecord)) out.push(r as BusRecord);
    } catch {
      // A torn last line from a crashed writer: skip it.
    }
  }
  return out;
}

// Unique by key (first copy wins), sorted.
export function mergeRecords(...lists: BusRecord[][]): BusRecord[] {
  const seen = new Map<string, BusRecord>();
  for (const list of lists) for (const r of list) {
    const k = recordKey(r);
    if (k && !seen.has(k)) seen.set(k, r);
  }
  return [...seen.values()].sort(order);
}

export function readThreadFile(cwd: string, thread: string): BusRecord[] {
  const path = threadPath(cwd, thread);
  return existsSync(path) ? mergeRecords(parseLines(readFileSync(path, "utf8"))) : [];
}

export function listThreads(cwd: string): string[] {
  const dir = threadsDir(cwd);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const m = /^(.+)\.jsonl$/.exec(f);
    return m && THREAD_ID.test(m[1]!) ? [m[1]!] : [];
  }).sort();
}

// Adds records to a thread's local file (under its lock, so a sync rewriting the file
// can't lose an append). Returns how many were new.
export function addRecords(cwd: string, thread: string, records: BusRecord[]): number {
  const path = threadPath(cwd, thread);
  mkdirSync(threadsDir(cwd), { recursive: true });
  return withLock(path, () => {
    const current = existsSync(path) ? parseLines(readFileSync(path, "utf8")) : [];
    const have = new Set(current.map(recordKey));
    const fresh = mergeRecords(records).filter((r) => !have.has(recordKey(r)));
    if (!fresh.length) return 0;
    writeJsonLines(path, mergeRecords(current, fresh));
    return fresh.length;
  });
}

function writeJsonLines(path: string, records: BusRecord[]): void {
  // writeJsonAtomic pretty-prints one value; a thread file is one compact line per record.
  const text = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeJsonAtomic(path, undefined, text);
}

export function deleteThread(cwd: string, thread: string): void {
  const path = threadPath(cwd, thread);
  if (!existsSync(path)) return;
  withLock(path, () => {
    if (existsSync(path)) unlinkSync(path);
  });
}

// Tombstones (.saw/org/pruned.json, thread -> when it was pruned): retention deletes a
// thread here, and the tombstone travels with the bus so no peer merges its copy back.
// Tombstones merge as a union (the earliest time wins), so every peer settles the same way.
export const prunedPath = (cwd: string): string => join(orgDir(cwd), "pruned.json");

export function parseTombstones(text: string): Record<string, string> {
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => THREAD_ID.test(e[0]) && isTime(e[1])));
  } catch {
    return {};
  }
}

export const prunedThreads = (cwd: string): Record<string, string> => (existsSync(prunedPath(cwd)) ? parseTombstones(readFileSync(prunedPath(cwd), "utf8")) : {});

// Records the tombstones, then deletes the threads. Returns the threads new to the list.
export function mergeTombstones(cwd: string, incoming: Record<string, string>): string[] {
  const path = prunedPath(cwd);
  mkdirSync(orgDir(cwd), { recursive: true });
  const fresh = withLock(path, () => {
    const have = prunedThreads(cwd);
    const added: string[] = [];
    let changed = false;
    for (const [t, at] of Object.entries(incoming)) {
      if (!THREAD_ID.test(t) || !isTime(at)) continue;
      if (!have[t]) added.push(t);
      if (!have[t] || at < have[t]!) {
        have[t] = at;
        changed = true;
      }
    }
    if (changed) writeJsonAtomic(path, Object.fromEntries(Object.entries(have).sort()));
    return added;
  });
  for (const t of Object.keys(incoming)) if (THREAD_ID.test(t)) deleteThread(cwd, t);
  return fresh;
}

export const tombstoneThreads = (cwd: string, threads: string[], now = new Date()): string[] =>
  mergeTombstones(cwd, Object.fromEntries(threads.map((t) => [t, now.toISOString()])));

// One line appended to a thread file. A torn last line (a writer that crashed mid-line)
// is closed off first, so it stays one bad line instead of swallowing this record.
function appendLine(path: string, record: BusRecord): void {
  const fd = openSync(path, "a+");
  try {
    const size = fstatSync(fd).size;
    let lead = "";
    if (size > 0) {
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] !== 10) lead = "\n";
    }
    writeSync(fd, lead + JSON.stringify(record) + "\n");
  } finally {
    closeSync(fd);
  }
}

export function fsTransport(cwd: string): Transport {
  return {
    name: "fs",
    append(thread, record) {
      const path = threadPath(cwd, thread);
      mkdirSync(threadsDir(cwd), { recursive: true });
      // One write of one line under the thread's lock: line-atomic.
      withLock(path, () => appendLine(path, record));
    },
    read: (thread) => readThreadFile(cwd, thread),
    threads: () => listThreads(cwd),
    sync: () => ({ ok: true, pulled: 0, pushed: 0, notes: [] }),
  };
}
