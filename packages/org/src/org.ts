// saw org tick | run | stop | status (plan 03 step 7). A tick is one pass, with no model
// call: sync the bus, collect finished runs (a crash releases the item and, after
// org.max_retries, blocks it and escalates), then pick and start new runs. State lives in
// .saw/org/dispatch.json, under a lock, so ticks from different processes don't collide.

import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { buildAssignment } from "./assignment";
import { recordRun, spendToday } from "./budget";
import { claimItem, getItem, listItems, loadOrg, logEvent, moveItem, releaseItem, sendMessage, syncBus, writeJsonAtomic, type Item, type Table } from "./core";
import { selectPicks, type Blocked, type RoleInfo } from "./dispatcher";
import type { Handle, Runner } from "./runner";

export interface DispatchState {
  handles: Handle[];
  retries: Record<string, number>;
  // When this dispatcher blocked an item at max_retries (so a human unblock can be told apart).
  escalated_at: Record<string, string>;
  stopping: boolean;
  blocked: Blocked[];
  last_tick?: string;
}

export interface OrgDeps {
  runners: Map<string, Runner>;
  now?: () => Date;
  newId?: () => string;
}

export interface TickResult {
  started: Handle[];
  finished: { handle: Handle; exit: string }[];
  blocked: Blocked[];
  escalated: string[];
}

const statePath = (cwd: string): string => join(cwd, ".saw", "org", "dispatch.json");

export function readDispatch(cwd: string): DispatchState {
  try {
    const fresh = (): DispatchState => ({ handles: [], retries: {}, escalated_at: {}, stopping: false, blocked: [] });
    return existsSync(statePath(cwd)) ? { ...fresh(), ...(JSON.parse(readFileSync(statePath(cwd), "utf8")) as DispatchState) } : fresh();
  } catch {
    return { handles: [], retries: {}, escalated_at: {}, stopping: false, blocked: [] };
  }
}

const save = (cwd: string, s: DispatchState): void => {
  mkdirSync(join(cwd, ".saw", "org"), { recursive: true });
  writeJsonAtomic(statePath(cwd), s);
};

const orgNum = (config: Table, key: string, fallback: number): number => {
  const v = ((config.org ?? {}) as Table)[key];
  return typeof v === "number" && v >= 0 ? v : fallback;
};

const leaseMinutes = (config: Table): number => {
  const m = ((config.board ?? {}) as Table).lease_minutes;
  return typeof m === "number" && m > 0 ? m : 30;
};

// Each role's runner, caps and team, from its file and [runners].
export function roleInfos(cwd: string, config: Table): { roles: Map<string, RoleInfo>; teamCaps: Record<string, number> } {
  const org = loadOrg(cwd, config);
  const def = (((config.runners ?? {}) as Table).default as string | undefined) ?? "worktree";
  const roles = new Map<string, RoleInfo>();
  for (const [id, chain] of org.roles) {
    const r = chain.role;
    roles.set(id, { runner: r.runner ?? def, ...(r.team ? { team: r.team } : {}), ...(r.max_concurrent ? { maxConcurrent: r.max_concurrent } : {}), ...(r.budget?.usd_per_day ? { usdPerDay: r.budget.usd_per_day } : {}) });
  }
  const teamCaps: Record<string, number> = {};
  for (const [id, found] of org.teams) {
    const t = (found as { value?: { budget_usd?: number } }).value;
    if (t?.budget_usd) teamCaps[id] = t.budget_usd;
  }
  return { roles, teamCaps };
}

// The runners enabled in [runners] and available now.
async function availableRunners(config: Table, runners: Map<string, Runner>): Promise<Set<string>> {
  const cfg = (config.runners ?? {}) as Record<string, { enabled?: boolean } | string>;
  const out = new Set<string>();
  for (const [id, r] of runners) {
    const c = cfg[id];
    if (typeof c === "object" && c.enabled === false) continue;
    if (await r.available()) out.add(id);
  }
  return out;
}


export async function tick(cwd: string, config: Table, deps: OrgDeps): Promise<TickResult> {
  const now = deps.now ?? (() => new Date());
  const result: TickResult = { started: [], finished: [], blocked: [], escalated: [] };
  // 1. Sync the bus (fs is local: nothing to do). Leases expire on read (listItems).
  const transport = ((config.bus ?? {}) as Table).transport;
  if (transport && transport !== "fs") syncBus(cwd, config, {}, now());

  const state = readDispatch(cwd);
  const maxRetries = orgNum(config, "max_retries", 2);
  const { roles, teamCaps } = roleInfos(cwd, config);

  // A crashed run (or a start that threw): release the item, count it, and at
  // org.max_retries block it and escalate to the human.
  const crashed = (itemId: string, role: string, text: string): void => {
    const item = getItem(cwd, itemId, now());
    if (item?.state === "claimed" && item.claimed_by === role) releaseItem(cwd, itemId, role, now());
    const tries = (state.retries[itemId] ?? 0) + 1;
    state.retries[itemId] = tries;
    logEvent(cwd, config, "warn", "org.crash", `${itemId} run by ${role} crashed (${tries}/${maxRetries})`, { item: itemId, role });
    if (tries < maxRetries) return;
    // Only a block that landed lets a later unblock reset the count (see step 3).
    if (moveItem(cwd, config, itemId, { state: "blocked" }, role, now()).ok) state.escalated_at[itemId] = now().toISOString();
    sendMessage(cwd, config, { from: role, to: "human", type: "escalation", item: itemId, body: `Run of ${itemId} by ${role} crashed ${tries} time(s) (org.max_retries ${maxRetries}); the item is blocked. Last output: ${text.slice(0, 500) || "(none)"}` }, { now: now() });
    result.escalated.push(itemId);
  };

  // 2. Collect finished runs.
  const still: Handle[] = [];
  for (const h of state.handles) {
    const runner = deps.runners.get(h.runner);
    const st = runner ? await runner.status(h) : "crashed";
    if (st === "running") {
      still.push(h);
      continue;
    }
    const res = runner ? await runner.collect(h) : { exit: "crashed" as const, usd: 0, tokens: 0, text: `no runner ${h.runner}` };
    recordRun(cwd, { at: now().toISOString(), role: h.role, ...(roles.get(h.role)?.team ? { team: roles.get(h.role)!.team } : {}), ...(h.item ? { item: h.item } : {}), runner: h.runner, usd: res.usd, tokens: res.tokens, exit: res.exit });
    result.finished.push({ handle: h, exit: res.exit });
    if (!h.item) continue;
    if (res.exit === "crashed") {
      crashed(h.item, h.role, res.text);
      continue;
    }
    // The agent didn't hand the item on: it goes back to ready.
    const item = getItem(cwd, h.item, now());
    if (item?.state === "claimed" && item.claimed_by === h.role) releaseItem(cwd, h.item, h.role, now());
    delete state.retries[h.item];
  }
  state.handles = still;

  // 3. Pick and start, unless stopping.
  if (!state.stopping) {
    const all = listItems(cwd, now());
    // An item this dispatcher blocked at max_retries that a human has since unblocked starts
    // its count again; one at max_retries that was never blocked stays out.
    for (const i of all) {
      if (i.state === "blocked" || !state.escalated_at[i.id]) continue;
      delete state.retries[i.id];
      delete state.escalated_at[i.id];
    }
    const items = all.filter((i) => (state.retries[i.id] ?? 0) < maxRetries);
    const { picks, blocked } = selectPicks({
      items,
      // A tick only starts item work: inbox-only picks would hold slots it never fills.
      inboxes: {},
      roles,
      teamCaps,
      running: state.handles.map((h) => ({ role: h.role, runner: h.runner, ...(h.item ? { item: h.item } : {}) })),
      spend: spendToday(cwd, now()),
      maxConcurrent: orgNum(config, "max_concurrent", 3) || 3,
      businessCap: orgNum(config, "budget_usd", 0),
      available: await availableRunners(config, deps.runners),
    });
    result.blocked = blocked;
    for (const p of picks) {
      if (!p.item) continue;
      const claim = claimItem(cwd, p.item, p.role, leaseMinutes(config), now());
      if (!claim.ok) {
        result.blocked.push({ role: p.role, item: p.item, reason: claim.reason });
        continue;
      }
      const role = roles.get(p.role)!;
      const spent = spendToday(cwd, now()).roles[p.role] ?? 0;
      const a = buildAssignment(cwd, config, claim.item, p.role, role.usdPerDay ? Math.max(0, role.usdPerDay - spent) : 0);
      const id = deps.newId?.() ?? `run_${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      try {
        const h = await deps.runners.get(p.runner)!.start(a, id);
        state.handles.push(h);
        result.started.push(h);
        logEvent(cwd, config, "info", "org.start", `${p.item} -> ${p.role} (${p.runner})`, { item: p.item, role: p.role, runner: p.runner });
      } catch (e) {
        // A start that throws is a crash: the next tick doesn't see a handle, so count it now.
        crashed(p.item, p.role, (e as Error).message);
        result.blocked.push({ role: p.role, item: p.item, reason: `runner ${p.runner} failed to start: ${(e as Error).message}` });
      }
    }
  }
  state.blocked = result.blocked;
  state.last_tick = now().toISOString();
  // Saved whole at the end; concurrent ticks are serialised by the caller's lock.
  save(cwd, state);
  return result;
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const BREAK_STALE_MS = 30_000;

// Clears a marker whose holder is gone without racing another breaker (as board.ts's D4):
// only the process that creates <marker>.break (O_EXCL) breaks it, and only if the marker
// still holds what it judged stale. A .break left by a crashed breaker is cleared once old.
function breakMarker(marker: string, seen: string): void {
  const guard = `${marker}.break`;
  let fd: number;
  try {
    fd = openSync(guard, "wx");
  } catch {
    try {
      if (Date.now() - statSync(guard).mtimeMs > BREAK_STALE_MS) rmSync(guard, { force: true });
    } catch {
      // Gone already.
    }
    return;
  }
  closeSync(fd);
  try {
    if (readFileSync(marker, "utf8") === seen) rmSync(marker, { force: true });
  } catch {
    // Released meanwhile.
  } finally {
    rmSync(guard, { force: true });
  }
}

// One dispatch.json writer at a time per project (tick, stop, resume): an O_EXCL marker
// holding "<pid> <token>". A marker whose pid is gone is broken; a live one makes the caller
// wait up to waitMs, then refuse.
async function withMarker<T>(cwd: string, fn: () => Promise<T>, waitMs = 0): Promise<T> {
  mkdirSync(join(cwd, ".saw", "org"), { recursive: true });
  const marker = `${statePath(cwd)}.tick`;
  const token = `${process.pid} ${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(marker, "wx");
      writeSync(fd, token);
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let seen = "";
      let mtimeMs = 0;
      try {
        ({ text: seen, mtimeMs } = readWithMtime(marker));
      } catch {
        continue; // Released meanwhile.
      }
      const pid = Number(seen.split(" ")[0]);
      // An empty marker is one being written (created, pid not yet in): held, unless old.
      const blankAndFresh = seen === "" && Date.now() - mtimeMs < BREAK_STALE_MS;
      if (!blankAndFresh && !(Number.isInteger(pid) && pid > 0 && pidAlive(pid))) {
        breakMarker(marker, seen);
        if (!existsSync(marker)) continue;
        // Another breaker holds .break: wait like for a live holder, never a hot spin.
        if (Date.now() >= deadline) throw new Error("another saw org tick is running");
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      if (Date.now() >= deadline) throw new Error("another saw org tick is running");
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    return await fn();
  } finally {
    // Rename first (atomic), so the token is checked on a file no other process can reach:
    // checking the marker path and then unlinking it could remove a successor's marker.
    const mine = `${marker}.release-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      renameSync(marker, mine);
      const fd = openSync(mine, "r");
      let text: string;
      try {
        text = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
      // Not ours (broken and retaken meanwhile): put it back unless a newer marker exists.
      if (text !== token) {
        try {
          linkSync(mine, marker);
        } catch {
          // A newer marker holds the path.
        }
      }
      unlinkSync(mine);
    } catch {
      // Gone already.
    }
  }
}

export const lockedTick = (cwd: string, config: Table, deps: OrgDeps): Promise<TickResult> => withMarker(cwd, () => tick(cwd, config, deps));

// Halt new dispatch, stop every run at a safe point, collect it and release its item, so
// no item stays claimed without a live handle. Under the tick marker, so a running tick
// can't write its handles back over the stop (waits for it).
export const stop = (cwd: string, config: Table, deps: OrgDeps, opts: { waitMs?: number } = {}): Promise<number> =>
  withMarker(cwd, () => stopNow(cwd, config, deps), opts.waitMs ?? 120_000);

async function stopNow(cwd: string, config: Table, deps: OrgDeps): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const { roles } = roleInfos(cwd, config);
  const state = readDispatch(cwd);
  state.stopping = true;
  let stopped = 0;
  for (const h of state.handles) {
    const runner = deps.runners.get(h.runner);
    if (runner) {
      await runner.stop(h);
      const res = await runner.collect(h);
      const team = roles.get(h.role)?.team;
      recordRun(cwd, { at: now().toISOString(), role: h.role, ...(team ? { team } : {}), ...(h.item ? { item: h.item } : {}), runner: h.runner, usd: res.usd, tokens: res.tokens, exit: "stopped" });
    }
    if (h.item) {
      const item = getItem(cwd, h.item, now());
      if (item?.state === "claimed" && item.claimed_by === h.role) releaseItem(cwd, h.item, h.role, now());
    }
    stopped++;
  }
  state.handles = [];
  save(cwd, state);
  logEvent(cwd, config, "info", "org.stop", `stopped ${stopped} run(s)`, {});
  return stopped;
}

// Clear the stop flag (saw org run starts dispatching again).
export const resume = (cwd: string, opts: { waitMs?: number } = {}): Promise<void> =>
  withMarker(cwd, async () => {
    const state = readDispatch(cwd);
    if (state.stopping) save(cwd, { ...state, stopping: false });
  }, opts.waitMs ?? 120_000);

export function statusLines(cwd: string, now = new Date()): string[] {
  const s = readDispatch(cwd);
  const items = listItems(cwd, now);
  const running = new Set(s.handles.flatMap((h) => (h.item ? [h.item] : [])));
  const blocked = new Map(s.blocked.flatMap((b) => (b.item ? [[b.item, b.reason] as const] : [])));
  const out = [`dispatch: ${s.stopping ? "stopped (saw org run resumes)" : "on"}${s.last_tick ? `, last tick ${s.last_tick}` : ", never ticked"}`];
  for (const h of s.handles) out.push(`running  ${h.item ?? "(inbox)"}  ${h.role} on ${h.runner} since ${h.started}`);
  const line = (i: Item, what: string): string => `${what.padEnd(8)} ${i.id}  ${i.owner}  ${i.title}`;
  for (const i of items) {
    if (running.has(i.id)) continue;
    if (i.state === "blocked") out.push(`${line(i, "blocked")}  (item blocked)`);
    else if (blocked.has(i.id)) out.push(`${line(i, "blocked")}  blocked: ${blocked.get(i.id)}`);
    else if (i.state === "ready") out.push(line(i, "waiting"));
    else if (i.state === "waiting_human") out.push(`${line(i, "waiting")}  (on the human)`);
  }
  for (const b of s.blocked.filter((x) => !x.item)) out.push(`blocked  ${b.role} inbox  blocked: ${b.reason}`);
  return out;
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
