// Hooks never re-prompt when nothing changed (plan 15 Part G, owner addition): each note
// fires once per session for a given fact, and again only when that fact changes.
// State: .saw/hook-seen.json, per session, cleared after a compact (the summary drops what
// was said, so it may be said once more). Tools may not read or write it (guard PRIVATE_ACCESS).
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Seen {
  session: string;
  seen: Record<string, string>;
}

const file = (cwd: string): string => join(cwd, ".saw", "hook-seen.json");

function load(cwd: string, session: string): Seen {
  try {
    const s = JSON.parse(readFileSync(file(cwd), "utf8")) as Seen;
    if (s && s.session === session && s.seen && typeof s.seen === "object") return s;
  } catch {
    // Missing or unreadable: nothing seen yet.
  }
  return { session, seen: {} };
}

function save(cwd: string, s: Seen): void {
  const path = file(cwd);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, path);
}

// True the first time this session sees `kind`/`key` with this fingerprint, and whenever the
// fingerprint changes; false for a repeat. Without a .saw folder nothing is stored, so
// every call is a first time (a note still shows; it just can't be de-duplicated).
export function once(cwd: string, session: string | undefined, kind: string, key: string, fingerprint: string): boolean {
  if (!existsSync(join(cwd, ".saw"))) return true;
  const s = load(cwd, session ?? "");
  const id = `${kind}\u0000${key}`;
  if (s.seen[id] === fingerprint) return false;
  s.seen[id] = fingerprint;
  try {
    save(cwd, s);
  } catch {
    // A note shown twice beats a hook that fails.
  }
  return true;
}

// After a compact: everything may be said once more.
export function forgetSeen(cwd: string): void {
  try {
    if (existsSync(file(cwd))) writeFileSync(file(cwd), JSON.stringify({ session: "", seen: {} }));
  } catch {
    // Nothing to forget.
  }
}

// A hook's JSON answer, or undefined when it is the same answer as last time for this kind/key.
export function onceOut<T>(cwd: string, session: string | undefined, kind: string, key: string, out: T | undefined): T | undefined {
  if (out === undefined) return undefined;
  return once(cwd, session, kind, key, JSON.stringify(out)) ? out : undefined;
}
