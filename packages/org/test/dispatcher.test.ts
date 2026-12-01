// Plan 03 step 1: dispatcher selection as a pure function, tested as a table.

import { expect, test } from "bun:test";
import type { Item } from "../src/core";
import { selectPicks, type DispatchInput, type RoleInfo } from "../src/dispatcher";

const T0 = new Date("2026-11-30T10:00:00.000Z");
let n = 0;
const item = (over: Partial<Item> = {}): Item => ({
  id: `itm_${String(++n).padStart(6, "0")}`, rev: 1, kind: "item", parent: null, title: "x", process: "p", stage: "build", owner: "dev",
  priority: 2, state: "ready", accept: [], artifacts: {}, evidence: [], budget: { tokens: 0, usd: 0 },
  claimed_by: null, lease_until: null, created: T0.toISOString(), updated: T0.toISOString(), ...over,
});

const roles = (extra: Record<string, Partial<RoleInfo>> = {}): Map<string, RoleInfo> =>
  new Map(Object.entries({ dev: { runner: "fake" }, qa: { runner: "fake", team: "eng" }, lead: { runner: "fake" }, ...extra }).map(([k, v]) => [k, { runner: "fake", ...v }]));

const input = (over: Partial<DispatchInput> = {}): DispatchInput => ({
  items: [], inboxes: {}, roles: roles(), teamCaps: {}, running: [], spend: { roles: {}, teams: {}, business: 0 },
  maxConcurrent: 3, businessCap: 0, available: new Set(["fake"]), ...over,
});

test("ready items go to their stage owner, by priority then age", () => {
  const a = item({ priority: 3, created: "2026-11-30T09:00:00.000Z" });
  const b = item({ priority: 1, created: "2026-11-30T09:30:00.000Z" });
  const c = item({ priority: 1, created: "2026-11-30T09:10:00.000Z", owner: "qa" });
  const r = selectPicks(input({ items: [a, b, c] }));
  expect(r.picks.map((p) => p.item)).toEqual([c.id, b.id, a.id]);
  expect(r.picks.map((p) => p.role)).toEqual(["qa", "dev", "dev"]);
});

test("only ready items; running items are skipped", () => {
  const ready = item();
  const claimed = item({ state: "claimed", claimed_by: "dev", lease_until: "2026-11-30T11:00:00.000Z" });
  const done = item({ state: "done" });
  const running = item();
  const r = selectPicks(input({ items: [ready, claimed, done, running], running: [{ role: "dev", item: running.id, runner: "fake" }] }));
  expect(r.picks.map((p) => p.item)).toEqual([ready.id]);
});

test("a role with unacked inbox messages is a candidate", () => {
  const r = selectPicks(input({ inboxes: { lead: 2, qa: 0 } }));
  expect(r.picks).toEqual([{ role: "lead", runner: "fake", reason: "inbox" }]);
});

test.each([
  ["role budget", { spend: { roles: { dev: 5 }, teams: {}, business: 0 }, roles: roles({ dev: { usdPerDay: 5 } }) }, "budget"],
  ["team budget", { spend: { roles: {}, teams: { eng: 9 }, business: 0 }, roles: roles({ dev: { team: "eng" } }), teamCaps: { eng: 9 } }, "budget"],
  ["business budget", { spend: { roles: {}, teams: {}, business: 20 }, businessCap: 20 }, "budget"],
  ["unavailable runner", { available: new Set<string>() }, "runner fake unavailable"],
  ["unknown role", { roles: new Map<string, RoleInfo>() }, "no role dev"],
] as [string, Partial<DispatchInput>, string][])("%s blocks the item", (_name, over, reason) => {
  const it = item();
  const r = selectPicks(input({ items: [it], ...over }));
  expect(r.picks).toEqual([]);
  expect(r.blocked).toEqual([{ role: "dev", item: it.id, reason }]);
});

test("org.max_concurrent and a role's max_concurrent cap picks", () => {
  const items = [item(), item(), item(), item({ owner: "qa" })];
  const r = selectPicks(input({ items, maxConcurrent: 2, running: [{ role: "lead", runner: "fake" }] }));
  expect(r.picks.length).toBe(1);
  expect(r.blocked.every((b) => b.reason === "max_concurrent")).toBe(true);
  const capped = selectPicks(input({ items, roles: roles({ dev: { maxConcurrent: 1 } }) }));
  expect(capped.picks.map((p) => p.role)).toEqual(["dev", "qa"]);
  expect(capped.blocked.map((b) => b.reason)).toEqual(["role dev at max_concurrent 1", "role dev at max_concurrent 1"]);
});
