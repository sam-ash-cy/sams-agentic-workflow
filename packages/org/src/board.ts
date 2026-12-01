// The work board (plan 02): goal -> epic -> item, one JSON file per item under
// .saw/org/board/. Every write is a compare-and-swap on `rev`, taken under a per-item
// lock file (created with O_EXCL), so two processes can never both win a claim. Claims
// are leases: past lease_until the item is ready again, so a dead runner releases it.
// Stage changes check the stage's gate and the next stage's required artifacts.

import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { logEvent } from "../../../cli/src/core-api";
import { firstStage, nextStages, ownerFor, TIER_NAMES, type Process, type Stage } from "./process";
import { loadProcesses } from "./scope";

export const STATES = ["ready", "claimed", "blocked", "waiting_human", "done", "cancelled"] as const;
export type State = (typeof STATES)[number];
export const KINDS = { goal: "gol", epic: "epc", item: "itm" } as const;
export type Kind = keyof typeof KINDS;

// The state machine as data: each action, the states it may start from and where it lands.
export const TRANSITIONS: Record<string, { from: State[]; to: State }> = {
  claim: { from: ["ready"], to: "claimed" },
  release: { from: ["claimed"], to: "ready" },
  expire: { from: ["claimed"], to: "ready" },
  block: { from: ["ready", "claimed"], to: "blocked" },
  unblock: { from: ["blocked"], to: "ready" },
  wait_human: { from: ["ready", "claimed"], to: "waiting_human" },
  resume: { from: ["waiting_human"], to: "ready" },
  finish: { from: ["ready", "claimed"], to: "done" },
  cancel: { from: ["ready", "claimed", "blocked", "waiting_human"], to: "cancelled" },
};

export const transition = (state: State, action: string): State | undefined =>
  TRANSITIONS[action]?.from.includes(state) ? TRANSITIONS[action]!.to : undefined;

export interface Evidence {
  check: string;
  result: "pass" | "fail";
  at: string;
  by?: string;
}

export interface Item {
  id: string;
  rev: number;
  kind: Kind;
  parent: string | null;
  title: string;
  process: string;
  stage: string;
  owner: string;
  priority: number;
  state: State;
  accept: string[];
  artifacts: Record<string, string>;
  evidence: Evidence[];
  budget: { tokens: number; usd: number };
  claimed_by: string | null;
  lease_until: string | null;
  created: string;
  updated: string;
  // Plan 04: the tier that selects the item's stages, and how many times rework sent it back.
  tier?: string;
  rework?: number;
}

export type Result = { ok: true; item: Item } | { ok: false; reason: string };

export const ITEM_ID = /^(?:gol|epc|itm)_[0-9a-z]{6,40}$/;
export const boardDir = (cwd: string): string => join(cwd, ".saw", "org", "board");
const itemPath = (cwd: string, id: string): string => join(boardDir(cwd), `${id}.json`);

// Time-sortable and unguessable: base36 milliseconds, a per-process sequence (so ids made
// in the same millisecond keep their order), then 40 random bits.
let lastMs = 0;
let seq = 0;
export function newId(prefix: string, now = new Date()): string {
  const ms = Math.max(now.getTime(), 0);
  seq = ms === lastMs ? seq + 1 : 0;
  lastMs = ms;
  return `${prefix}_${ms.toString(36).padStart(9, "0")}${Math.min(seq, 1295).toString(36).padStart(2, "0")}${randomBytes(5).toString("hex")}`;
}

// A short pause without a timer (the CLI is synchronous). Only lock contention waits.
const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);
// Windows refuses a rename or read while another process (a virus scanner, an indexer) has
// the file open: retry for up to 2 seconds.
function retry<T>(fn: () => T): T {
  const deadline = Date.now() + 2_000;
  for (;;) {
    try {
      return fn();
    } catch (e) {
      if (Date.now() > deadline || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
      pause(2 + Math.floor(Math.random() * 8));
    }
  }
}

// A lock with no readable holder (a crash between create and write) is stale after this.
const BLANK_LOCK_MS = 10_000;
// Any lock this old is stale: covers a dead holder's pid reused by another process. Lock
// sections are a read and a write, so no live holder keeps one this long.
const ANCIENT_LOCK_MS = 10 * 60_000;
const LOCK_WAIT_MS = 15_000;

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

// Whether the lock whose text is `holder` (and age ageMs) belongs to no live process.
function lockStale(holder: string, ageMs: number): boolean {
  if (ageMs > ANCIENT_LOCK_MS) return true;
  const pid = Number(/^(\d+)\b/.exec(holder)?.[1]);
  if (!Number.isInteger(pid) || pid <= 0) return ageMs > BLANK_LOCK_MS;
  return pid !== process.pid && !pidAlive(pid);
}

// Breaks a stale lock without racing another breaker (D4): only the process that creates
// <lock>.break (O_EXCL) may break, and it re-reads the lock under that file, so it only ever
// removes the very lock it judged stale. Nobody else removes a lock it doesn't hold, so a
// live holder's lock is never taken. A .break left by a crashed breaker is cleared once old.
function breakLock(lock: string, seen: string): void {
  const guard = `${lock}.break`;
  let fd: number;
  try {
    fd = openSync(guard, "wx");
  } catch {
    try {
      if (Date.now() - statSync(guard).mtimeMs > BLANK_LOCK_MS) unlinkSync(guard);
    } catch {
      // Gone already.
    }
    return;
  }
  closeSync(fd);
  try {
    if (readFileSync(lock, "utf8") === seen) unlinkSync(lock);
  } catch {
    // Released meanwhile.
  } finally {
    try {
      unlinkSync(guard);
    } catch {
      // Cleared by age on a later break.
    }
  }
}

// Runs fn holding <path>.lock (created with O_EXCL and holding "<pid> <token>"). A lock
// is broken only when its holder is gone (see lockStale).
export function withLock<T>(path: string, fn: () => T, opts: { waitMs?: number } = {}): T {
  const lock = `${path}.lock`;
  const token = `${process.pid} ${randomBytes(6).toString("hex")}`;
  const deadline = Date.now() + (opts.waitMs ?? LOCK_WAIT_MS);
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try {
        writeSync(fd, token);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !TRANSIENT.has(code ?? "")) throw e;
      try {
        const { text: holder, mtimeMs } = readWithMtime(lock);
        if (lockStale(holder, Date.now() - mtimeMs)) {
          breakLock(lock, holder);
          continue;
        }
      } catch {
        // Released (or broken) by someone else meanwhile: try again.
      }
      if (Date.now() > deadline) throw new Error(`${path} is locked by another saw (${lock})`);
      pause(2 + Math.floor(Math.random() * 10));
    }
  }
  try {
    return fn();
  } finally {
    try {
      // Only our own lock: one broken as stale may since be someone else's (D4).
      retry(() => {
        if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
      });
    } catch {
      // A lock left behind holds this pid: it is broken once this process exits.
    }
  }
}

// Write to a temp file, then rename over the target: readers see the old or the new file, never
// half. The one exception is the Windows fallback below, where an unlocked reader can briefly
// see a partial file (parseItem drops it for that read); the temp copy is kept until the
// in-place write lands, so a crash there leaves the whole new copy beside the target.
export function writeJsonAtomic(path: string, value: unknown, text = JSON.stringify(value, null, 2) + "\n"): void {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx");
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  try {
    retry(() => renameSync(tmp, path));
  } catch (e) {
    // On Windows a scanner can hold the target open without delete sharing for seconds, which
    // blocks a rename over it but not a write into it. Callers write under the item's lock.
    const fallback = TRANSIENT.has((e as NodeJS.ErrnoException).code ?? "") && existsSync(path);
    if (fallback) retry(() => writeFileSync(path, text));
    try {
      unlinkSync(tmp);
    } catch {
      // Nothing to clean.
    }
    if (!fallback) throw e;
  }
}

const time = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const text = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\r\n]/.test(v);
const relPath = (v: unknown): boolean => text(v, 1024) && !isAbsolute(v) && !/^[A-Za-z]:/.test(v) && !v.split(/[\\/]/).includes("..");

function validEvidence(e: unknown): e is Evidence {
  const x = e as Evidence;
  return !!x && typeof x === "object" && typeof x.check === "string" && /^[a-z0-9_:-]{1,80}$/.test(x.check) && (x.result === "pass" || x.result === "fail") && time(x.at) && (x.by === undefined || text(x.by));
}

// Every field of an item checked: what a peer's copy (git merge) must pass to be kept.
export function validItem(v: unknown): v is Item {
  const i = v as Item;
  if (!i || typeof i !== "object" || Array.isArray(i)) return false;
  if (typeof i.id !== "string" || !ITEM_ID.test(i.id) || !Object.hasOwn(KINDS, i.kind) || !i.id.startsWith(`${KINDS[i.kind]}_`)) return false;
  if (!Number.isInteger(i.rev) || i.rev < 1 || !(STATES as readonly string[]).includes(i.state)) return false;
  if (i.parent !== null && (typeof i.parent !== "string" || !ITEM_ID.test(i.parent))) return false;
  if (!text(i.title) || !text(i.process, 64) || !text(i.stage, 64) || !text(i.owner, 64)) return false;
  if (!Number.isInteger(i.priority) || i.priority < 0 || i.priority > 9) return false;
  if (!Array.isArray(i.accept) || !i.accept.every((c) => typeof c === "string" && c.length <= 1000)) return false;
  if (!i.artifacts || typeof i.artifacts !== "object" || Array.isArray(i.artifacts)) return false;
  if (!Object.entries(i.artifacts).every(([k, p]) => /^[a-z][a-z0-9_-]{0,63}$/.test(k) && relPath(p))) return false;
  if (!Array.isArray(i.evidence) || !i.evidence.every(validEvidence)) return false;
  if (!i.budget || typeof i.budget.tokens !== "number" || typeof i.budget.usd !== "number") return false;
  if (i.state === "claimed" ? !text(i.claimed_by) || !time(i.lease_until) : i.claimed_by !== null || i.lease_until !== null) return false;
  if (i.tier !== undefined && !TIER_NAMES.includes(i.tier)) return false;
  if (i.rework !== undefined && (!Number.isInteger(i.rework) || i.rework < 0)) return false;
  return time(i.created) && time(i.updated);
}

function parseItem(raw: string): Item | undefined {
  try {
    const v = JSON.parse(raw) as unknown;
    return validItem(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export const leaseLive = (item: Item, now: Date): boolean => item.state === "claimed" && !!item.lease_until && Date.parse(item.lease_until) > now.getTime();
const expired = (item: Item, now: Date): boolean => item.state === "claimed" && !leaseLive(item, now);
const unclaim = (item: Item): Item => ({ ...item, claimed_by: null, lease_until: null });
// The item as of now: an expired lease reads as ready. Computed, never written by a read.
const asOf = (item: Item, now: Date): Item => (expired(item, now) ? { ...unclaim(item), state: "ready" } : item);

// The stored item; with now, as of now (an expired lease reads as ready).
export function getItem(cwd: string, id: string, now?: Date): Item | undefined {
  if (!ITEM_ID.test(id)) return undefined;
  const path = itemPath(cwd, id);
  if (!existsSync(path)) return undefined;
  const item = parseItem(retry(() => readFileSync(path, "utf8")));
  if (item?.id !== id) return undefined;
  return now ? asOf(item, now) : item;
}

// Read, change and write one item under its lock. fn returns the new item, or a string
// refusing the change. An expired lease is returned to ready before fn sees the item.
export function updateItem(cwd: string, id: string, now: Date, fn: (item: Item) => Item | string): Result {
  if (!ITEM_ID.test(id)) return { ok: false, reason: `"${id}" isn't an item id` };
  const path = itemPath(cwd, id);
  if (!existsSync(path)) return { ok: false, reason: `no item ${id} (saw board list)` };
  return withLock(path, (): Result => {
    const current = getItem(cwd, id);
    if (!current) return { ok: false, reason: `${id}: the item file is unreadable` };
    const next = fn(asOf(current, now));
    if (typeof next === "string") return { ok: false, reason: next };
    const written: Item = { ...next, id, rev: current.rev + 1, updated: now.toISOString() };
    // Reads drop what fails validItem, so never write it (D2): the item would vanish.
    if (!validItem(written)) return { ok: false, reason: `${id}: that change leaves an invalid item (a value too long, empty or holding a newline)` };
    writeJsonAtomic(path, written);
    return { ok: true, item: written };
  });
}

// Compare-and-swap: writes item as rev expectedRev + 1 only if the stored rev is expectedRev.
export function casWrite(cwd: string, item: Item, expectedRev: number, now = new Date()): Result {
  let seen = 0;
  const r = updateItem(cwd, item.id, now, (cur) => {
    seen = cur.rev;
    return cur.rev === expectedRev ? item : "conflict";
  });
  return !r.ok && r.reason === "conflict" ? { ok: false, reason: `${item.id} changed (rev ${seen}, expected ${expectedRev})` } : r;
}

export interface NewItem {
  title: string;
  kind?: Kind;
  parent?: string;
  process?: string;
  stage?: string;
  priority?: number;
  accept?: string[];
  tier?: string;
}

type Processes = ReturnType<typeof loadProcesses>;
const processIn = (processes: Processes, id: string): Process | undefined => {
  const found = processes.get(id) as { process?: Process; value?: Process } | undefined;
  return found?.process ?? found?.value;
};
const processFor = (cwd: string, config: Table, id: string): Process | undefined => processIn(loadProcesses(cwd, config), id);

export function addItem(cwd: string, config: Table, input: NewItem, now = new Date()): Item {
  const title = input.title.trim();
  if (!title) throw new Error("an item needs a title");
  if (title.length > 200) throw new Error("a title may be at most 200 characters");
  const kind = input.kind ?? "item";
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`kind must be one of ${Object.keys(KINDS).join(", ")}`);
  if (input.parent !== undefined && !getItem(cwd, input.parent)) throw new Error(`no parent item ${input.parent}`);
  const processId = input.process ?? (((config.org ?? {}) as Table).default_process as string | undefined) ?? "sdlc-v1";
  const p = processFor(cwd, config, processId);
  if (!p) throw new Error(`no process "${processId}" (saw process show <id>)`);
  if (input.tier !== undefined && !TIER_NAMES.includes(input.tier)) throw new Error(`tier must be one of ${TIER_NAMES.join(", ")}`);
  const stage = input.stage ?? firstStage(p, input.tier);
  if (!p.stages[stage]) throw new Error(`process ${processId} has no stage "${stage}"`);
  const at = now.toISOString();
  const item: Item = {
    id: newId(KINDS[kind], now),
    rev: 1,
    kind,
    parent: input.parent ?? null,
    title,
    process: processId,
    stage,
    owner: ownerFor(p.stages[stage]!, input.tier),
    priority: input.priority ?? 2,
    state: "ready",
    accept: input.accept ?? [],
    artifacts: {},
    evidence: [],
    budget: { tokens: 0, usd: 0 },
    claimed_by: null,
    lease_until: null,
    created: at,
    updated: at,
    ...(input.tier ? { tier: input.tier } : {}),
  };
  if (!validItem(item)) throw new Error("that item would be invalid: a title, stage or criterion is too long or holds a newline");
  mkdirSync(boardDir(cwd), { recursive: true });
  // Written whole to a temp file, then linked to its name: a reader never sees half an
  // item, and link (unlike rename) fails rather than overwrite an existing file.
  const path = itemPath(cwd, item.id);
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx");
  try {
    try {
      writeSync(fd, JSON.stringify(item, null, 2) + "\n");
    } finally {
      closeSync(fd);
    }
    retry(() => linkSync(tmp, path));
  } finally {
    retry(() => unlinkSync(tmp));
  }
  return item;
}

// Every readable item as of now (expired leases read as ready; nothing is written).
// Unreadable files are skipped.
export function listItems(cwd: string, now = new Date()): Item[] {
  const dir = boardDir(cwd);
  if (!existsSync(dir)) return [];
  const items: Item[] = [];
  for (const f of readdirSync(dir)) {
    const m = /^(.+)\.json$/.exec(f);
    if (!m || !ITEM_ID.test(m[1]!)) continue;
    const item = getItem(cwd, m[1]!, now);
    if (item) items.push(item);
  }
  return items.sort((a, b) => a.priority - b.priority || a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

export function claimItem(cwd: string, id: string, who: string, leaseMinutes: number, now = new Date()): Result {
  const minutes = leaseMinutes > 0 ? leaseMinutes : 30;
  return updateItem(cwd, id, now, (item) => {
    // The holder renews its own lease.
    const renew = item.state === "claimed" && item.claimed_by === who;
    if (item.state === "claimed" && !renew) return `${id} is claimed by ${item.claimed_by} until ${item.lease_until}`;
    if (!renew && !transition(item.state, "claim")) return `${id} is ${item.state}: only a ready item can be claimed`;
    return { ...item, state: "claimed", claimed_by: who, lease_until: new Date(now.getTime() + minutes * 60_000).toISOString() };
  });
}

export function releaseItem(cwd: string, id: string, who: string, now = new Date()): Result {
  return updateItem(cwd, id, now, (item) => {
    if (item.state !== "claimed") return `${id} is ${item.state}, not claimed`;
    if (item.claimed_by !== who) return `${id} is claimed by ${item.claimed_by}, not ${who}`;
    return { ...unclaim(item), state: "ready" };
  });
}

// A path inside the project, or undefined.
export function insideProject(cwd: string, path: string): string | undefined {
  if (!path || isAbsolute(path)) return undefined;
  const rel = relative(cwd, resolve(cwd, path));
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.replace(/\\/g, "/") : undefined;
}

export function setArtifact(cwd: string, id: string, name: string, path: string, now = new Date()): Result {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name)) return { ok: false, reason: `artifact name "${name}" must match [a-z][a-z0-9_-]*` };
  const rel = insideProject(cwd, path);
  if (!rel) return { ok: false, reason: `artifact ${path} must be a path inside the project` };
  if (!existsSync(join(cwd, rel))) return { ok: false, reason: `missing artifact ${rel}` };
  return updateItem(cwd, id, now, (item) => ({ ...item, artifacts: { ...item.artifacts, [name]: rel } }));
}

export function addEvidence(cwd: string, id: string, check: string, result: "pass" | "fail", now = new Date(), by?: string): Result {
  if (!/^[a-z0-9_:-]{1,80}$/.test(check)) return { ok: false, reason: `check "${check}" must match [a-z0-9_:-]+` };
  if (result !== "pass" && result !== "fail") return { ok: false, reason: "result must be pass or fail" };
  return updateItem(cwd, id, now, (item) => ({ ...item, evidence: [...item.evidence, { check, result, at: now.toISOString(), ...(by ? { by } : {}) }] }));
}

// The evidence a gate needs: check:<name> -> <name>; review:<role> and human as themselves.
export const gateCheck = (gate: string): string => (gate.startsWith("check:") ? gate.slice(6) : gate);

// Who must have recorded a gate's evidence: review:<role> counts only when that role
// recorded it, so one role can't sign off another's review. check:<name> evidence is
// self-asserted by whoever runs saw board evidence (it is not tied to saw run results).
const gateSigner = (gate: string): string | undefined => (gate.startsWith("review:") ? gate.slice(7) : undefined);

export function gateProblem(item: Item, stageName: string, stage: Stage): string | undefined {
  const gate = stage.gate;
  if (!gate || gate === "none") return undefined;
  const check = gateCheck(gate);
  const signer = gateSigner(gate);
  const last = [...item.evidence].reverse().find((e) => e.check === check && (!signer || e.by === signer));
  if (last?.result === "pass") return undefined;
  const as = signer ? ` --as ${signer}` : "";
  return `gate ${gate} of stage ${stageName} has not passed: missing evidence "${check}" pass${signer ? ` by ${signer}` : ""}${last ? ` (last result: ${last.result})` : ""}; record it with saw board evidence ${item.id} ${check} pass${as}`;
}

export function requiresProblem(cwd: string, item: Item, stageName: string, stage: Stage, extra: Record<string, string> = {}): string | undefined {
  for (const name of stage.requires ?? []) {
    const path = extra[name] ?? item.artifacts[name];
    if (!path) return `stage ${stageName} requires artifact "${name}": none recorded (saw board artifact ${item.id} ${name} <path>)`;
    const rel = insideProject(cwd, path);
    if (!rel || !existsSync(join(cwd, rel))) return `stage ${stageName} requires artifact "${name}": missing artifact ${path}`;
  }
  return undefined;
}

export interface MoveTarget {
  stage?: string;
  state?: State;
}

// The action that reaches each state from the item's current one.
function actionFor(from: State, to: State): string | undefined {
  if (to === "ready") return from === "blocked" ? "unblock" : from === "waiting_human" ? "resume" : from === "claimed" ? "release" : undefined;
  return { blocked: "block", waiting_human: "wait_human", done: "finish", cancelled: "cancel" }[to as string];
}

export function moveItem(cwd: string, config: Table, id: string, target: MoveTarget, who: string, now = new Date()): Result {
  let gateRefused = false;
  // Loaded before the lock: the lock is held only for the read and the write.
  const processes = loadProcesses(cwd, config);
  const r = updateItem(cwd, id, now, (item) => {
    if (leaseLive(item, now) && item.claimed_by !== who) return `${id} is claimed by ${item.claimed_by} until ${item.lease_until}`;
    const p = processIn(processes, item.process);
    const stage = p?.stages[item.stage];
    if (target.state) {
      const action = actionFor(item.state, target.state);
      if (target.state === "claimed") return "use saw board claim to claim an item";
      if (!action || !transition(item.state, action)) return `${id} can't go from ${item.state} to ${target.state}`;
      if (target.state === "done") {
        if (!p || !stage) return `${id}: process ${item.process} or stage ${item.stage} not found`;
        const ahead = nextStages(p, item.stage, item.tier);
        if (ahead.length) return `${id} is at stage ${item.stage}, not the last stage: move it to ${ahead.join(" or ")} first`;
        const gate = gateProblem(item, item.stage, stage);
        if (gate) {
          gateRefused = true;
          return gate;
        }
      }
      const next = { ...item, state: transition(item.state, action)! };
      return next.state === "claimed" ? next : unclaim(next);
    }
    const to = target.stage;
    if (!to) return "move needs a stage or --state";
    if (!p || !stage) return `${id}: process ${item.process} or stage ${item.stage} not found`;
    if (item.state !== "ready" && item.state !== "claimed") return `${id} is ${item.state}: only a ready or claimed item changes stage`;
    // Stages outside the item's tier are skipped over (plan 04).
    const allowed = nextStages(p, item.stage, item.tier);
    if (!allowed.includes(to)) return `stage ${item.stage} can only move to ${allowed.join(" or ") || "done (saw board move --state done)"}`;
    const toStage = p.stages[to]!;
    const problem = gateProblem(item, item.stage, stage) ?? requiresProblem(cwd, item, to, toStage);
    if (problem) {
      gateRefused = true;
      return problem;
    }
    return { ...unclaim(item), stage: to, owner: ownerFor(toStage, item.tier), state: "ready" };
  });
  if (r.ok) logEvent(cwd, config, "info", "board.move", `${id} -> ${target.stage ?? target.state}`, { item: id, stage: r.item.stage, state: r.item.state, by: who });
  else if (gateRefused) logEvent(cwd, config, "warn", "board.gate", r.reason, { item: id });
  return r;
}

// Read a file and its mtime through one descriptor, so the two can't come from different files (CodeQL js/file-system-race).
function readWithMtime(path: string): { text: string; mtimeMs: number } {
  const fd = openSync(path, "r");
  try {
    return { text: readFileSync(fd, "utf8"), mtimeMs: fstatSync(fd).mtimeMs };
  } finally {
    closeSync(fd);
  }
}
