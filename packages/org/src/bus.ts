// The message bus (plan 02): threads of messages between roles, teams, topics and the
// human, append-only JSONL under .saw/org/threads/. An inbox is a query over threads.
// Every send is checked first: known sender and recipient, no secret in the body, trust
// no higher than the origin allows, handoff artifacts present. Escalations route up
// reports_to and end at the human; architectural decisions become ADR drafts.

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { logEvent } from "../../../cli/src/core-api";
import { getItem, insideProject, ITEM_ID, newId, type Item } from "./board";
import { busSecretLabels, MAX_BODY, MESSAGE_ID, THREAD_ID, TRUST, TYPES, validAck, validMessage, type MessageType, type Trust } from "./records";
import { ID } from "./role";
import { loadOrg, loadProcesses } from "./scope";
import type { Process } from "./process";
import { fsTransport, listThreads, prunedThreads, readThreadFile, tombstoneThreads, type SyncOptions, type Transport } from "./transport-fs";
import { gitTransport } from "./transport-git";
import { ghCli, githubTransport } from "./transport-github";

export { threadsDir } from "./transport-fs";
export { MAX_BODY, MESSAGE_ID, TRUST, TYPES, type MessageType, type Trust } from "./records";

export interface Message {
  id: string;
  ts: string;
  thread: string;
  item?: string;
  from: string;
  to: string;
  type: MessageType;
  trust: Trust;
  body: string;
  artifacts: string[];
  needs_ack: boolean;
  architectural?: boolean;
}

export interface Ack {
  ack: string;
  by: string;
  ts: string;
}

export interface SendInput {
  from: string;
  to: string;
  type: string;
  body: string;
  thread?: string;
  item?: string;
  // "path" or "name=path"; a named artifact can satisfy a stage's requires.
  artifacts?: string[];
  trust?: string;
  needs_ack?: boolean;
  architectural?: boolean;
  title?: string;
}

export type SendResult = { ok: true; message: Message; notes: string[] } | { ok: false; reason: string };

// Only well-formed records on this thread count (records.ts): a malformed line is skipped.
export function readThread(cwd: string, thread: string): { messages: Message[]; acks: Ack[] } {
  const records = THREAD_ID.test(thread) ? readThreadFile(cwd, thread) : [];
  return { messages: records.filter((r) => validMessage(r, thread)) as unknown as Message[], acks: records.filter(validAck) as unknown as Ack[] };
}

// Each role's reports_to, from every scope.
function roleMap(cwd: string, config: Table): Map<string, { reports_to?: string; team?: string; subscribes?: string[]; autonomy?: Record<string, string> }> {
  const org = loadOrg(cwd, config);
  return new Map([...org.roles].map(([id, chain]) => [id, chain.role]));
}

// The hops an escalation from `from` takes: up reports_to through known roles (a loop or
// an unknown manager stops the walk), always ending at "human".
export function escalationChain(from: string, roles: Map<string, { reports_to?: string }>): string[] {
  const chain: string[] = [];
  const seen = new Set([from]);
  let cur = roles.get(from)?.reports_to;
  while (cur && roles.has(cur) && !seen.has(cur)) {
    chain.push(cur);
    seen.add(cur);
    cur = roles.get(cur)!.reports_to;
  }
  chain.push("human");
  return chain;
}

// The first manager of `from` that `other` is, or reports up to; "human" when none is shared.
export function commonManager(from: string, other: string, roles: Map<string, { reports_to?: string }>): string {
  const theirs = new Set([other, ...escalationChain(other, roles)]);
  return escalationChain(from, roles).find((m) => theirs.has(m)) ?? "human";
}

function processFor(cwd: string, config: Table, id: string): Process | undefined {
  const found = loadProcesses(cwd, config).get(id) as { process?: Process; value?: Process } | undefined;
  return found?.process ?? found?.value;
}

// Artifacts on a handoff: every path must exist inside the project, and the next stage
// (owned by the recipient) must find each artifact it requires.
function handoffProblem(cwd: string, config: Table, item: Item, to: string, named: Record<string, string>): string | undefined {
  const p = processFor(cwd, config, item.process);
  const stage = p?.stages[item.stage];
  if (!p || !stage) return undefined;
  const next = (stage.next ?? []).filter((n) => p.stages[n]);
  const owned = next.filter((n) => p.stages[n]!.owner === to);
  for (const name of owned.length ? owned : next) {
    for (const need of p.stages[name]!.requires ?? []) {
      const path = named[need] ?? item.artifacts[need];
      const rel = path ? insideProject(cwd, path) : undefined;
      if (!rel || !existsSync(join(cwd, rel))) return `missing artifact "${need}" (stage ${name} requires it)`;
    }
  }
  return undefined;
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "decision";

// docs/decisions/NNNN-<slug>.md with the next free number, status proposed.
function writeAdrDraft(cwd: string, m: Message, title: string): string {
  const dir = join(cwd, "docs", "decisions");
  mkdirSync(dir, { recursive: true });
  const used = readdirSync(dir).map((f) => /^(\d{4})-/.exec(f)?.[1]).filter(Boolean).map(Number);
  const date = m.ts.slice(0, 10);
  const lines = m.body.split("\n");
  const firstIdx = lines.findIndex((l) => l.trim());
  const context = lines.slice(firstIdx + 1).join("\n").trim();
  for (let n = Math.max(0, ...used) + 1; ; n++) {
    const num = String(n).padStart(4, "0");
    const rel = `docs/decisions/${num}-${slug(title)}.md`;
    const text = `# ADR ${num}: ${title}

- Status: **proposed** (draft from bus message ${m.id} by ${m.from}, ${date}; the owner accepts or rejects it)
- Date: ${date}
- Related: thread ${m.thread}${m.item ? `, item ${m.item}` : ""}

## Context

${context || "To be written."}

## Decision

${title}

## Consequences

- To be written before this is accepted.
`;
    try {
      const fd = openSync(join(cwd, rel), "wx");
      try {
        writeSync(fd, text);
      } finally {
        closeSync(fd);
      }
      return rel;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export function sendMessage(cwd: string, config: Table, input: SendInput, opts: { now?: Date; origin?: Trust } = {}): SendResult {
  const now = opts.now ?? new Date();
  const refuse = (reason: string): SendResult => {
    logEvent(cwd, config, "warn", "bus.refused", reason, { type: input.type, from: input.from });
    return { ok: false, reason };
  };
  if (!(TYPES as readonly string[]).includes(input.type)) return refuse(`type must be one of ${TYPES.join(", ")}`);
  const type = input.type as MessageType;
  if (typeof input.body !== "string" || !input.body.trim()) return refuse("a message needs a body");
  if (Buffer.byteLength(input.body) > MAX_BODY) return refuse(`a message body may be at most ${MAX_BODY} bytes`);
  const roles = roleMap(cwd, config);
  const org = loadOrg(cwd, config);
  if (input.from !== "human" && !roles.has(input.from)) return refuse(`no role "${input.from}" to send from (saw role list)`);
  if (roles.get(input.from)?.autonomy?.send_message === "never") return refuse(`role ${input.from} may not send messages (autonomy.send_message = never)`);

  let to = input.to;
  if (type === "escalation") {
    // Disagreement protocol (plan 04): a dispute with another role goes to the lowest
    // manager both report to; one not settled in that exchange goes to the human.
    const prior = input.thread !== undefined && THREAD_ID.test(input.thread) && readThread(cwd, input.thread).messages.some((m) => m.type === "escalation");
    to = prior || input.to === "human" ? "human" : roles.has(input.to) ? commonManager(input.from, input.to, roles) : escalationChain(input.from, roles)[0]!;
  } else if (to.startsWith("team:")) {
    if (!org.teams.has(to.slice(5))) return refuse(`no team "${to.slice(5)}" (saw team list)`);
  } else if (to.startsWith("topic:")) {
    if (!ID.test(to.slice(6))) return refuse(`topic "${to.slice(6)}" must match ${ID.source}`);
  } else if (to !== "human" && !roles.has(to)) return refuse(`no role "${to}" to send to (saw role list)`);

  const origin: Trust = opts.origin ?? (process.env.SAW_ORIGIN === "external" ? "external" : "internal");
  const trust = input.trust ?? origin;
  if (!(TRUST as readonly string[]).includes(trust)) return refuse("trust must be internal or external");
  if (origin === "external" && trust === "internal") return refuse("external-origin messages can't be trust: internal");

  const secrets = busSecretLabels(`${input.title ?? ""}\n${input.body}`);
  if (secrets.length) return refuse(`the message holds a secret (${secrets.join(", ")}); not sent. Pass a reference to where it is stored instead`);

  if (input.thread !== undefined && !THREAD_ID.test(input.thread)) return refuse(`"${input.thread}" isn't a thread id`);
  // A pruned thread's records are skipped everywhere, so a send to it would be lost (D5).
  if (input.thread !== undefined && prunedThreads(cwd)[input.thread]) return refuse(`thread ${input.thread} was pruned: start a new thread`);
  let item: Item | undefined;
  if (input.item !== undefined) {
    if (!ITEM_ID.test(input.item) || !(item = getItem(cwd, input.item))) return refuse(`no item ${input.item} (saw board list)`);
  }
  const named: Record<string, string> = {};
  const artifacts: string[] = [];
  for (const a of input.artifacts ?? []) {
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(0, eq) : undefined;
    const path = eq > 0 ? a.slice(eq + 1) : a;
    const rel = insideProject(cwd, path);
    if (!rel) return refuse(`artifact ${path} must be a path inside the project`);
    if (!existsSync(join(cwd, rel))) return refuse(`missing artifact ${rel}`);
    if (name) named[name] = rel;
    artifacts.push(name ? `${name}=${rel}` : rel);
  }
  if (type === "handoff") {
    if (!item) return refuse("a handoff needs --item <id>");
    const problem = handoffProblem(cwd, config, item, to, named);
    if (problem) return refuse(problem);
  }

  const message: Message = {
    id: newId("msg", now),
    ts: now.toISOString(),
    thread: input.thread ?? newId("thr", now),
    ...(item ? { item: item.id } : {}),
    from: input.from,
    to,
    type,
    trust: trust as Trust,
    body: input.body,
    artifacts,
    needs_ack: input.needs_ack ?? type !== "status",
    ...(type === "decision" && input.architectural ? { architectural: true } : {}),
  };
  fsTransport(cwd).append(message.thread, message as unknown as Record<string, unknown>);
  const notes: string[] = [];
  if (message.architectural) {
    const title = (input.title?.trim() || message.body.split("\n").find((l) => l.trim())!.trim()).slice(0, 80);
    notes.push(`ADR draft ${writeAdrDraft(cwd, message, title)}`);
  }
  logEvent(cwd, config, "info", "bus.send", `${message.type} ${message.from} -> ${message.to}`, { type: message.type, to: message.to, thread: message.thread });
  return { ok: true, message, notes };
}

// Where to find a message by id, for ack.
function findMessage(cwd: string, id: string): Message | undefined {
  for (const t of listThreads(cwd)) {
    const m = readThread(cwd, t).messages.find((x) => x.id === id);
    if (m) return m;
  }
  return undefined;
}

export function ackMessage(cwd: string, id: string, by: string, now = new Date()): { ok: true } | { ok: false; reason: string } {
  if (!MESSAGE_ID.test(id)) return { ok: false, reason: `"${id}" isn't a message id` };
  const m = findMessage(cwd, id);
  if (!m) return { ok: false, reason: `no message ${id}` };
  const ack: Ack = { ack: id, by, ts: now.toISOString() };
  fsTransport(cwd).append(m.thread, ack as unknown as Record<string, unknown>);
  return { ok: true };
}

// Unacked messages addressed to the role, a team it is on, or a topic it subscribes to
// (for "human": messages to human). A sender never gets its own message back.
export function inbox(cwd: string, config: Table, role: string): Message[] {
  const org = loadOrg(cwd, config);
  const r = org.roles.get(role)?.role;
  const teams = new Set<string>();
  if (r?.team) teams.add(r.team);
  for (const [id, t] of org.teams) if (t.value.members.includes(role)) teams.add(id);
  const topics = new Set(r?.subscribes ?? []);
  const mine = (to: string): boolean => to === role || (to.startsWith("team:") && teams.has(to.slice(5))) || (to.startsWith("topic:") && topics.has(to.slice(6)));
  const out: Message[] = [];
  for (const t of listThreads(cwd)) {
    const { messages, acks } = readThread(cwd, t);
    const acked = new Set(acks.filter((a) => a.by === role).map((a) => a.ack));
    for (const m of messages) if (m.from !== role && mine(m.to) && !acked.has(m.id)) out.push(m);
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id));
}

const retentionDays = (config: Table): number => {
  const d = ((config.bus ?? {}) as Table).retention_days;
  return typeof d === "number" && d > 0 ? d : 0;
};

// Threads whose every item is done, and done for longer than bus.retention_days.
// Threads with no item, or an item that isn't done, are kept. 0 days: nothing is pruned.
export function prunable(cwd: string, config: Table, now = new Date()): string[] {
  const days = retentionDays(config);
  if (!days) return [];
  const cutoff = now.getTime() - days * 86_400_000;
  return listThreads(cwd).filter((t) => {
    const items = [...new Set(readThread(cwd, t).messages.map((m) => m.item).filter((i): i is string => !!i))];
    if (!items.length) return false;
    return items.every((id) => {
      const it = getItem(cwd, id);
      return it?.state === "done" && Date.parse(it.updated) < cutoff;
    });
  });
}

export function pruneThreads(cwd: string, config: Table, now = new Date(), dryRun = false): string[] {
  const gone = prunable(cwd, config, now);
  if (!dryRun) {
    // Tombstoned, not just deleted: the git and github transports carry the tombstone,
    // so a peer's copy of the thread isn't merged back in.
    if (gone.length) tombstoneThreads(cwd, gone, now);
    if (gone.length) logEvent(cwd, config, "info", "bus.prune", `pruned ${gone.length} thread(s)`, { threads: gone.length });
  }
  return gone;
}

export function transportFor(cwd: string, config: Table): Transport {
  const name = ((config.bus ?? {}) as Table).transport ?? "fs";
  if (name === "git") return gitTransport(cwd, config);
  if (name === "github") {
    if (!((config.features ?? {}) as Record<string, boolean>).bus_github) throw new Error("bus.transport is github but features.bus_github is off: turn it on to use the github mirror");
    return githubTransport(cwd, config, ghCli(cwd));
  }
  if (name !== "fs") throw new Error(`bus.transport must be fs, git or github, not "${String(name)}"`);
  return fsTransport(cwd);
}

// saw bus sync: exchange with the remote, pruning before anything is published.
export function syncBus(cwd: string, config: Table, opts: SyncOptions = {}, now = new Date()): ReturnType<Transport["sync"]> {
  const t = transportFor(cwd, config);
  const r = t.sync({ ...opts, beforeCommit: () => pruneThreads(cwd, config, now) });
  if (t.name === "fs") pruneThreads(cwd, config, now);
  logEvent(cwd, config, r.ok ? "info" : "warn", "bus.sync", `${t.name}: pulled ${r.pulled}, pushed ${r.pushed}`, { transport: t.name, pulled: r.pulled, pushed: r.pushed, ok: r.ok });
  return r;
}
