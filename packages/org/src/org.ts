// saw org tick | run | stop | status (plan 03 step 7). A tick is one pass, with no model
// call: sync the bus, collect finished runs (a crash releases the item and, after
// org.max_retries, blocks it and escalates), then pick and start new runs. State lives in
// .saw/org/dispatch.json, under a lock, so ticks from different processes don't collide.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { buildAssignment } from "./assignment";
import { recordRun, spendToday } from "./budget";
import { claimItem, getItem, inbox, listItems, loadOrg, logEvent, moveItem, releaseItem, sendMessage, syncBus, writeJsonAtomic, type Item, type Table } from "./core";
import { selectPicks, type Blocked, type RoleInfo } from "./dispatcher";
import type { Handle, Runner } from "./runner";

export interface DispatchState {
  handles: Handle[];
  retries: Record<string, number>;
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
const EMPTY: DispatchState = { handles: [], retries: {}, stopping: false, blocked: [] };

export function readDispatch(cwd: string): DispatchState {
  try {
    return existsSync(statePath(cwd)) ? { ...EMPTY, ...(JSON.parse(readFileSync(statePath(cwd), "utf8")) as DispatchState) } : { ...EMPTY };
  } catch {
    return { ...EMPTY };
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

function unackedByRole(cwd: string, config: Table, roles: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const role of roles) out[role] = inbox(cwd, config, role).length;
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
    // The agent didn't hand the item on: it goes back to ready.
    const item = getItem(cwd, h.item, now());
    if (item?.state === "claimed" && item.claimed_by === h.role) releaseItem(cwd, h.item, h.role, now());
    if (res.exit !== "crashed") {
      delete state.retries[h.item];
      continue;
    }
    const tries = (state.retries[h.item] ?? 0) + 1;
    state.retries[h.item] = tries;
    logEvent(cwd, config, "warn", "org.crash", `${h.item} run by ${h.role} crashed (${tries}/${maxRetries})`, { item: h.item, role: h.role });
    if (tries >= maxRetries) {
      moveItem(cwd, config, h.item, { state: "blocked" }, h.role, now());
      sendMessage(cwd, config, { from: h.role, to: "human", type: "escalation", item: h.item, body: `Run of ${h.item} by ${h.role} crashed ${tries} time(s) (org.max_retries ${maxRetries}); the item is blocked. Last output: ${res.text.slice(0, 500) || "(none)"}` }, { now: now() });
      result.escalated.push(h.item);
    }
  }
  state.handles = still;

  // 3. Pick and start, unless stopping.
  if (!state.stopping) {
    const items = listItems(cwd, now()).filter((i) => !(state.retries[i.id] !== undefined && state.retries[i.id]! >= maxRetries));
    const { picks, blocked } = selectPicks({
      items,
      inboxes: unackedByRole(cwd, config, roles.keys()),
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
      if (!p.item) continue; // An inbox-only pick needs an item to assign: listed in status.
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
        releaseItem(cwd, p.item, p.role, now());
        state.retries[p.item] = (state.retries[p.item] ?? 0) + 1;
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

// One tick at a time per project: an O_EXCL marker holding this pid. A marker whose pid is
// gone (a crashed tick) is cleared; a live one refuses the second tick.
export async function lockedTick(cwd: string, config: Table, deps: OrgDeps): Promise<TickResult> {
  mkdirSync(join(cwd, ".saw", "org"), { recursive: true });
  const marker = `${statePath(cwd)}.tick`;
  for (let tries = 0; ; tries++) {
    try {
      const fd = openSync(marker, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || tries > 0) throw new Error("another saw org tick is running");
      const pid = Number(readFileSync(marker, "utf8"));
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) throw new Error("another saw org tick is running");
      rmSync(marker, { force: true });
    }
  }
  try {
    return await tick(cwd, config, deps);
  } finally {
    rmSync(marker, { force: true });
  }
}

// Halt new dispatch, stop every run at a safe point, collect it and release its item, so
// no item stays claimed without a live handle.
export async function stop(cwd: string, config: Table, deps: OrgDeps): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const state = readDispatch(cwd);
  state.stopping = true;
  let stopped = 0;
  for (const h of state.handles) {
    const runner = deps.runners.get(h.runner);
    if (runner) {
      await runner.stop(h);
      const res = await runner.collect(h);
      recordRun(cwd, { at: now().toISOString(), role: h.role, ...(h.item ? { item: h.item } : {}), runner: h.runner, usd: res.usd, tokens: res.tokens, exit: "stopped" });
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
export function resume(cwd: string): void {
  const state = readDispatch(cwd);
  if (!state.stopping) return;
  save(cwd, { ...state, stopping: false });
}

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
