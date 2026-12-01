// Rework (plan 04): verify and review send an item back to build with the findings as a
// review message. Each loop is logged as a mistake for the stage sent back
// (.saw/org/mistakes.jsonl, the plan 13 ledger), keyed by a fingerprint of the findings.
// The same fingerprint twice, or more than sdlc.max_rework loops, escalates to the human
// instead of looping again.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { logEvent } from "../../../cli/src/core-api";
import { getItem, leaseLive, updateItem, type Item } from "./board";
import { sendMessage, type Message } from "./bus";
import { ownerFor, stagesForTier, type Process } from "./process";
import { loadProcesses } from "./scope";

export const BUILD = "build";
export const DEFAULT_MAX_REWORK = 3;

export const mistakesPath = (cwd: string): string => join(cwd, ".saw", "org", "mistakes.jsonl");

export interface Mistake {
  ts: string;
  item: string;
  // The stage the work was sent back to, and the stage that sent it.
  stage: string;
  from: string;
  by: string;
  fingerprint: string;
}

export interface ReworkInput {
  by: string;
  findings: string;
}

export type ReworkResult = { ok: true; message: Message; escalated: boolean } | { ok: false; reason: string };

// Findings that differ only in case, spacing or digits are the same mistake.
export function fingerprint(findings: string): string {
  const norm = findings.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

export function maxRework(config: Table): number {
  const v = ((config.sdlc ?? {}) as { max_rework?: unknown }).max_rework;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : DEFAULT_MAX_REWORK;
}

export function readMistakes(cwd: string): Mistake[] {
  if (!existsSync(mistakesPath(cwd))) return [];
  return readFileSync(mistakesPath(cwd), "utf8").split("\n").flatMap((l) => {
    try {
      const m = JSON.parse(l) as Mistake;
      return m && typeof m.item === "string" && typeof m.fingerprint === "string" ? [m] : [];
    } catch {
      return [];
    }
  });
}

function processOf(cwd: string, config: Table, id: string): Process | undefined {
  const found = loadProcesses(cwd, config).get(id);
  return found?.process;
}

export interface ReworkOptions {
  // Test seam: runs after the first read, before the locked write.
  beforeWrite?: () => void;
}

export function reworkItem(cwd: string, config: Table, id: string, input: ReworkInput, now = new Date(), opts: ReworkOptions = {}): ReworkResult {
  const refuse = (reason: string): ReworkResult => {
    logEvent(cwd, config, "warn", "board.rework_refused", reason, { item: id, by: input.by });
    return { ok: false, reason };
  };
  const findings = input.findings.trim();
  if (!findings) return refuse("rework needs the findings");
  const item = getItem(cwd, id, now);
  if (!item) return refuse(`no item ${id} (saw board list)`);
  const p = processOf(cwd, config, item.process);
  const stage = p?.stages[item.stage];
  const build = p?.stages[BUILD];
  if (!p || !stage || !build) return refuse(`${id}: process ${item.process} has no ${BUILD} stage`);
  // Run before the lock for a clear early refusal, and again inside it (the item may move).
  const stale = (i: Item): string | undefined => {
    if (i.stage !== item.stage) return `${id} moved to ${i.stage} meanwhile`;
    if (i.state !== "ready" && i.state !== "claimed") return `${id} is ${i.state}: only a ready or claimed item can be sent back`;
    if (leaseLive(i, now) && i.claimed_by !== input.by) return `${id} is claimed by ${i.claimed_by}`;
    return undefined;
  };
  const early = stale(item);
  if (early) return refuse(early);
  // Only a stage after build on the item's path, with build among its next stages.
  const path = item.tier ? stagesForTier(p, item.tier) : Object.keys(p.stages);
  if (!(stage.next ?? []).includes(BUILD) || path.indexOf(item.stage) <= path.indexOf(BUILD)) return refuse(`stage ${item.stage} can't send work back to ${BUILD}`);
  // Review reports come from the reviewing stage's owner or its gate role, never from
  // whoever builds (plan 04: asserted by from).
  const owner = ownerFor(stage, item.tier);
  const signer = stage.gate?.startsWith("review:") ? stage.gate.slice(7) : undefined;
  const builder = ownerFor(build, item.tier);
  if (input.by === builder || (input.by !== owner && input.by !== signer)) return refuse(`only ${[owner, signer].filter((r, i, a) => r && a.indexOf(r) === i).join(" or ")} can send ${id} back from ${item.stage}`);

  const fp = fingerprint(findings);
  const seen = readMistakes(cwd).some((m) => m.item === id && m.stage === BUILD && m.fingerprint === fp);
  const limit = maxRework(config);
  opts.beforeWrite?.();

  // Decide escalate vs. loop from the locked item, so concurrent reworks can't both loop.
  let loops = 0;
  let escalate = false;
  const r = updateItem(cwd, id, now, (i) => {
    const why = stale(i);
    if (why) return why;
    loops = i.rework ?? 0;
    escalate = seen || loops >= limit;
    return escalate
      ? { ...i, state: "waiting_human", claimed_by: null, lease_until: null }
      : { ...i, stage: BUILD, owner: builder, state: "ready", claimed_by: null, lease_until: null, rework: loops + 1 };
  });
  if (!r.ok) return refuse(r.reason);
  // Ledger only once the board write has landed.
  const mistake: Mistake = { ts: now.toISOString(), item: id, stage: BUILD, from: item.stage, by: input.by, fingerprint: fp };
  mkdirSync(dirname(mistakesPath(cwd)), { recursive: true });
  appendFileSync(mistakesPath(cwd), JSON.stringify(mistake) + "\n");
  const moved = escalate ? `${id} is now waiting_human` : `${id} is back at ${BUILD}`;

  if (escalate) {
    const why = seen ? "the same findings came back after a rework" : `it has been sent back ${loops} time(s) (sdlc.max_rework = ${limit})`;
    const sent = sendMessage(cwd, config, { from: input.by, to: "human", type: "escalation", item: id, body: `${id} stays at ${item.stage}: ${why}.\n\nFindings:\n${findings}` }, { now });
    if (!sent.ok) return refuse(`${moved}, but the escalation wasn't sent: ${sent.reason}`);
    logEvent(cwd, config, "warn", "board.rework_escalated", `${id} escalated: ${why}`, { item: id, stage: item.stage, loops });
    return { ok: true, message: sent.message, escalated: true };
  }

  const sent = sendMessage(cwd, config, { from: input.by, to: builder, type: "review", item: id, body: `Sent back from ${item.stage} (rework ${loops + 1} of ${limit}):\n\n${findings}` }, { now });
  if (!sent.ok) return refuse(`${moved}, but the review message wasn't sent: ${sent.reason}`);
  logEvent(cwd, config, "info", "board.rework", `${id} ${item.stage} -> ${BUILD}`, { item: id, from: item.stage, by: input.by, loops: loops + 1 });
  return { ok: true, message: sent.message, escalated: false };
}
