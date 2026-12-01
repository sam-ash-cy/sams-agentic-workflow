// saw org standup (plan 04): a deterministic digest from the board and the threads,
// with no model call. Done in the last day, in progress, blocked, waiting on the human,
// and the messages to the human nobody has acknowledged yet.

import type { Table } from "../../../cli/src/core-api";
import { listItems, type Item } from "./board";
import { readThread, type Message } from "./bus";
import { listThreads } from "./transport-fs";

export const STANDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface Standup {
  done: Item[];
  inProgress: Item[];
  blocked: Item[];
  waiting: Item[];
  askedHuman: Message[];
  lines: string[];
}

const byPriority = (a: Item, b: Item): number => a.priority - b.priority || a.id.localeCompare(b.id);

export function standup(cwd: string, _config: Table, now = new Date()): Standup {
  const items = listItems(cwd, now).filter((i) => i.kind === "item" || i.kind === "epic" || i.kind === "goal");
  const since = now.getTime() - STANDUP_WINDOW_MS;
  const done = items.filter((i) => i.state === "done" && Date.parse(i.updated) >= since).sort(byPriority);
  const inProgress = items.filter((i) => i.state === "claimed").sort(byPriority);
  const blocked = items.filter((i) => i.state === "blocked").sort(byPriority);
  const waiting = items.filter((i) => i.state === "waiting_human").sort(byPriority);
  const askedHuman: Message[] = [];
  for (const thread of listThreads(cwd)) {
    const { messages, acks } = readThread(cwd, thread);
    const acked = new Set(acks.map((a) => a.ack));
    for (const m of messages) if (m.to === "human" && m.needs_ack && !acked.has(m.id)) askedHuman.push(m);
  }
  askedHuman.sort((a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id));

  const row = (i: Item): string => `  ${i.id}  ${i.title}  [${i.stage}, ${i.owner}${i.claimed_by ? `, ${i.claimed_by}` : ""}${i.rework ? `, rework ${i.rework}` : ""}]`;
  const section = (title: string, list: Item[]): string[] => [`${title} (${list.length})`, ...(list.length ? list.map(row) : ["  none"])];
  const lines = [
    `Standup ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    ...section("Done", done),
    ...section("In progress", inProgress),
    ...section("Blocked", blocked),
    ...section("Waiting on human", waiting),
    `Asked of the human (${askedHuman.length})`,
    ...(askedHuman.length ? askedHuman.map((m) => `  ${m.id}  ${m.type} from ${m.from}${m.item ? ` on ${m.item}` : ""}: ${m.body.split("\n")[0]!.slice(0, 100)}`) : ["  none"]),
  ];
  return { done, inProgress, blocked, waiting, askedHuman, lines };
}
