// The dispatcher's choice (plan 03 step 1), a pure function: given the board, the inboxes,
// the roles, what is running and what has been spent, which roles start now and on what.
// No I/O and no model call, so it is tested as a table.

import type { Item } from "./core";

export interface RoleInfo {
  runner: string;
  team?: string;
  maxConcurrent?: number;
  // The role's daily spend cap (budget.usd_per_day); 0 or unset: none.
  usdPerDay?: number;
}

export interface Running {
  role: string;
  item?: string;
  runner: string;
}

export interface Spend {
  roles: Record<string, number>;
  teams: Record<string, number>;
  business: number;
}

export interface DispatchInput {
  items: Item[];
  // Unacked inbox messages per role.
  inboxes: Record<string, number>;
  roles: Map<string, RoleInfo>;
  teamCaps: Record<string, number>;
  running: Running[];
  spend: Spend;
  maxConcurrent: number;
  businessCap: number;
  available: Set<string>;
}

export interface Pick {
  role: string;
  item?: string;
  runner: string;
  reason: "item" | "inbox";
}

export interface Blocked {
  role: string;
  item?: string;
  reason: string;
}

const over = (spent: number | undefined, cap: number | undefined): boolean => !!cap && cap > 0 && (spent ?? 0) >= cap;

export function selectPicks(input: DispatchInput): { picks: Pick[]; blocked: Blocked[] } {
  const picks: Pick[] = [];
  const blocked: Blocked[] = [];
  const busy = new Set(input.running.flatMap((r) => (r.item ? [r.item] : [])));
  const perRole = new Map<string, number>();
  for (const r of input.running) perRole.set(r.role, (perRole.get(r.role) ?? 0) + 1);

  const ready = input.items
    .filter((i) => i.state === "ready" && !busy.has(i.id))
    .sort((a, b) => a.priority - b.priority || a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  const candidates: { role: string; item?: string; reason: Pick["reason"] }[] = ready.map((i) => ({ role: i.owner, item: i.id, reason: "item" }));
  const withWork = new Set(candidates.map((c) => c.role).concat(input.running.map((r) => r.role)));
  for (const role of Object.keys(input.inboxes).sort()) {
    if ((input.inboxes[role] ?? 0) > 0 && !withWork.has(role)) candidates.push({ role, reason: "inbox" });
  }

  for (const c of candidates) {
    const block = (reason: string): void => {
      blocked.push({ role: c.role, ...(c.item ? { item: c.item } : {}), reason });
    };
    const role = input.roles.get(c.role);
    if (!role) {
      block(`no role ${c.role}`);
      continue;
    }
    if (!input.available.has(role.runner)) {
      block(`runner ${role.runner} unavailable`);
      continue;
    }
    if (over(input.spend.roles[c.role], role.usdPerDay) || (role.team && over(input.spend.teams[role.team], input.teamCaps[role.team])) || over(input.spend.business, input.businessCap)) {
      block("budget");
      continue;
    }
    if (input.running.length + picks.length >= input.maxConcurrent) {
      block("max_concurrent");
      continue;
    }
    const mine = perRole.get(c.role) ?? 0;
    if (role.maxConcurrent && mine >= role.maxConcurrent) {
      block(`role ${c.role} at max_concurrent ${role.maxConcurrent}`);
      continue;
    }
    perRole.set(c.role, mine + 1);
    picks.push({ role: c.role, ...(c.item ? { item: c.item } : {}), runner: role.runner, reason: c.reason });
  }
  return { picks, blocked };
}
