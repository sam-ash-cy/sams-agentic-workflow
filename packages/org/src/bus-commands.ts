// saw board add|list|show|move|claim|release|evidence|artifact, saw msg send|inbox|ack|thread,
// saw bus sync|prune (plan 02). Who acts: SAW_ROLE when set (--as can't name another
// role); inside Claude Code without SAW_ROLE, solo (--as can name only solo); otherwise
// --as (or --from), else human. Acting as human where it grants something (a human
// gate's evidence, a message from human, an ack for human) is owner-only.

import { closeSync, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { logEvent } from "../../../cli/src/core-api";
import { redactText } from "../../../cli/src/core-api";
import { addEvidence, addItem, claimItem, getItem, insideProject, KINDS, listItems, moveItem, releaseItem, setArtifact, STATES, type Item, type Kind, type State } from "./board";
import { reworkItem } from "./rework";
import { ackMessage, inbox, MAX_BODY, pruneThreads, readThread, sendMessage, syncBus, type Trust } from "./bus";

export const BUS_USAGE = `  board add "<title>" [--kind goal|epic|item] [--parent <id>] [--process <p>] [--stage <s>] [--priority <n>] [--tier <t>] [--accept "<c>"]...
  board list [--state <s>] [--json] | show <id>      work items under .saw/org/board/ (expired leases return to ready)
  board claim|release <id> [--as <role>]             take or give back an item's lease ([board] lease_minutes)
  board move <id> <stage> | --state <state> [--as <role>]   change stage (the stage's gate must have passed) or state
  board evidence <id> <check> pass|fail | artifact <id> <name> <path>   what gates and handoffs check
  board rework <id> --body "<findings>" [--as <role>]   send an item back to build (escalates after sdlc.max_rework)
  msg send --to <role|team:<id>|topic:<id>|human> --type <t> --body "<text>" | --body-file <f> [--from <role>] [--thread <id>] [--item <id>] [--artifact [name=]<path>]... [--trust internal|external] [--architectural [--title "<t>"]] [--no-ack]
  msg inbox [--as <role>] [--json] | ack <msg-id> [--as <role>] | thread <id> [--export]
  bus sync [--push] [--post] | prune [--dry-run]     exchange with bus.transport (git: the saw-org branch; github: features.bus_github); prune: threads of done items past bus.retention_days`;

interface BusArgs {
  positional: string[];
  values: Record<string, string>;
  lists: Record<string, string[]>;
  flags: Set<string>;
}

const VALUES = ["--as", "--from", "--to", "--type", "--body", "--body-file", "--thread", "--item", "--trust", "--title", "--process", "--stage", "--priority", "--kind", "--parent", "--state", "--tier"];
const LISTS = ["--artifact", "--accept"];
// main.ts's global flags, taken there: skip them and their value.
const GLOBAL_VALUES = ["--set", "--scope"];

function parse(argv: string[]): BusArgs {
  const a: BusArgs = { positional: [], values: {}, lists: {}, flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (GLOBAL_VALUES.includes(x)) i++;
    else if (VALUES.includes(x) || LISTS.includes(x)) {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${x} needs a value`);
      i++;
      if (VALUES.includes(x)) a.values[x.slice(2)] = v;
      else (a.lists[x.slice(2)] ??= []).push(v);
    } else if (x.startsWith("--")) a.flags.add(x);
    else a.positional.push(x);
  }
  return a;
}

const inClaudeCode = (): boolean => !!process.env.CLAUDECODE || !!process.env.CLAUDE_CODE_ENTRYPOINT;
// Owner-only, like saw task waive: not inside Claude Code, and only with a terminal.
const ownerTerminal = (): boolean => !inClaudeCode() && !!process.stdin.isTTY;

function who(a: BusArgs, flag = "as"): string {
  const env = process.env.SAW_ROLE;
  const asked = a.values[flag];
  if (env) {
    if (asked && asked !== env) throw new Error(`SAW_ROLE is ${env}: --${flag} can't name another role`);
    return env;
  }
  // An agent with no SAW_ROLE is the solo role: it can't speak as another role or the human.
  if (inClaudeCode()) {
    if (asked && asked !== "solo") throw new Error(`inside Claude Code without SAW_ROLE you act as solo: --${flag} can't name ${asked} (set SAW_ROLE for a role's session)`);
    return "solo";
  }
  return asked ?? "human";
}

const leaseMinutes = (config: Table): number => {
  const m = ((config.board ?? {}) as Table).lease_minutes;
  return typeof m === "number" && m > 0 ? m : 30;
};

const line = (i: Item): string =>
  `${i.id}  ${i.state.padEnd(13)} ${`${i.process}/${i.stage}`.padEnd(20)} ${i.owner.padEnd(14)} ${(i.claimed_by ? `${i.claimed_by} until ${i.lease_until}` : "-").padEnd(12)} ${i.title}`;

export function busCommand(argv: string[], cwd: string, config: Table): number {
  const fail = (m: string): number => {
    console.error(`saw: ${m}`);
    return 1;
  };
  let a: BusArgs;
  try {
    a = parse(argv);
  } catch (e) {
    return fail((e as Error).message);
  }
  const [command, sub, key, arg3, arg4] = a.positional;
  const now = new Date();
  try {
    if (command === "board") return board(sub, key, arg3, arg4);
    if (command === "msg") return msg(sub, key);
    if (command === "bus") return bus(sub);
  } catch (e) {
    return fail((e as Error).message);
  }
  return fail(`usage:\n${BUS_USAGE}`);

  function board(sub?: string, id?: string, x?: string, y?: string): number {
    if (sub === "add" && id) {
      const kind = (a.values.kind ?? "item") as Kind;
      if (!Object.hasOwn(KINDS, kind)) return fail(`--kind must be one of ${Object.keys(KINDS).join(", ")}`);
      const priority = a.values.priority === undefined ? undefined : Number(a.values.priority);
      if (priority !== undefined && (!Number.isInteger(priority) || priority < 0 || priority > 9)) return fail("--priority must be a whole number from 0 to 9");
      const item = addItem(cwd, config, { title: id, kind, parent: a.values.parent, process: a.values.process, stage: a.values.stage, priority, accept: a.lists.accept, tier: a.values.tier }, now);
      logEvent(cwd, config, "info", "board.add", `${item.id} ${item.title}`, { item: item.id });
      console.log(`added ${item.id} (${item.process}/${item.stage}, owner ${item.owner})`);
      return 0;
    }
    if (sub === "list" || (!sub && !id)) {
      const state = a.values.state;
      if (state && !(STATES as readonly string[]).includes(state)) return fail(`--state must be one of ${STATES.join(", ")}`);
      const items = listItems(cwd, now).filter((i) => !state || i.state === state);
      if (a.flags.has("--json")) console.log(JSON.stringify(items, null, 2));
      else {
        for (const i of items) console.log(line(i));
        console.log(`${items.length} item(s)`);
      }
      return 0;
    }
    if (sub === "show" && id) {
      const item = getItem(cwd, id, now);
      if (!item) return fail(`no item ${id} (saw board list)`);
      console.log(JSON.stringify(item, null, 2));
      return 0;
    }
    if (sub === "claim" && id) {
      const actor = who(a);
      const r = claimItem(cwd, id, actor, leaseMinutes(config), now);
      logEvent(cwd, config, "info", "board.claim", r.ok ? `${actor} claimed ${id}` : r.reason, { item: id, by: actor, won: r.ok });
      if (!r.ok) return fail(r.reason);
      console.log(`claimed ${id} as ${actor} until ${r.item.lease_until}`);
      return 0;
    }
    if (sub === "release" && id) {
      const r = releaseItem(cwd, id, who(a), now);
      if (!r.ok) return fail(r.reason);
      console.log(`released ${id}`);
      return 0;
    }
    if (sub === "move" && id) {
      const state = a.values.state;
      if (state && !(STATES as readonly string[]).includes(state)) return fail(`--state must be one of ${STATES.join(", ")}`);
      if (!state && !x) return fail("usage: saw board move <id> <stage> | --state <state>");
      const r = moveItem(cwd, config, id, state ? { state: state as State } : { stage: x }, who(a), now);
      if (!r.ok) return fail(r.reason);
      console.log(`${id}: ${r.item.process}/${r.item.stage}, ${r.item.state}, owner ${r.item.owner}`);
      return 0;
    }
    if (sub === "evidence" && id && x && (y === "pass" || y === "fail")) {
      if (x === "human" && !ownerTerminal()) return fail("only you can record a human gate: run saw board evidence <id> human pass yourself, in your own terminal, outside Claude Code");
      const r = addEvidence(cwd, id, x, y, now, who(a));
      if (!r.ok) return fail(r.reason);
      console.log(`${id}: evidence ${x} ${y}`);
      return 0;
    }
    if (sub === "rework" && id) {
      const findings = a.values.body;
      if (!findings) return fail('usage: saw board rework <id> --body "<findings>" [--as <role>]');
      const r = reworkItem(cwd, config, id, { by: who(a), findings }, now);
      if (!r.ok) return fail(r.reason);
      console.log(r.escalated ? `${id}: escalated to the human (${r.message.id})` : `${id}: back to build (${r.message.id})`);
      return 0;
    }
    if (sub === "artifact" && id && x && y) {
      const r = setArtifact(cwd, id, x, y, now);
      if (!r.ok) return fail(r.reason);
      console.log(`${id}: artifact ${x} = ${r.item.artifacts[x]}`);
      return 0;
    }
    return fail(`usage:\n${BUS_USAGE}`);
  }

  function msg(sub?: string, id?: string): number {
    if (sub === "send") {
      const from = who(a, "from");
      if (from === "human" && !ownerTerminal()) return fail("only you can send as human: pass --from <role> (or set SAW_ROLE), or run it yourself in your own terminal");
      let body = a.values.body;
      if (a.values["body-file"] !== undefined) {
        const rel = insideProject(cwd, a.values["body-file"]);
        if (!rel) return fail("--body-file must be a path inside the project");
        const path = join(cwd, rel);
        // A symlink inside the project may point out of it (S6): check where it lands.
        const real = realpathSync(path);
        const root = realpathSync(cwd);
        const out = relative(root, real);
        if (!out || out.startsWith("..") || isAbsolute(out)) return fail("--body-file must be a path inside the project");
        // Size and contents through one descriptor: the file can't be swapped between them.
        const fd = openSync(real, "r");
        try {
          if (fstatSync(fd).size > MAX_BODY) return fail(`--body-file is over ${MAX_BODY} bytes`);
          body = readFileSync(fd, "utf8");
        } finally {
          closeSync(fd);
        }
      }
      if (body === undefined) return fail("msg send needs --body or --body-file");
      if (!a.values.type) return fail("msg send needs --type");
      if (!a.values.to && a.values.type !== "escalation") return fail("msg send needs --to (an escalation routes itself)");
      const r = sendMessage(cwd, config, {
        from,
        to: a.values.to ?? "",
        type: a.values.type,
        body,
        thread: a.values.thread,
        item: a.values.item,
        artifacts: a.lists.artifact,
        trust: a.values.trust as Trust | undefined,
        needs_ack: a.flags.has("--no-ack") ? false : undefined,
        architectural: a.flags.has("--architectural"),
        title: a.values.title,
      }, { now });
      if (!r.ok) return fail(r.reason);
      console.log(`sent ${r.message.id} on ${r.message.thread} to ${r.message.to}`);
      for (const n of r.notes) console.log(n);
      return 0;
    }
    if (sub === "inbox") {
      const role = who(a);
      const list = inbox(cwd, config, role);
      if (a.flags.has("--json")) console.log(JSON.stringify(list, null, 2));
      else {
        for (const m of list) console.log(`${m.id}  ${m.ts}  ${m.from} -> ${m.to}  ${m.type}${m.trust === "external" ? " [external]" : ""}  ${m.body.split("\n")[0]!.slice(0, 80)}`);
        console.log(`${list.length} unacked message(s) for ${role}`);
      }
      return 0;
    }
    if (sub === "ack" && id) {
      const actor = who(a);
      if (actor === "human" && !ownerTerminal()) return fail("only you can ack for human: run saw msg ack <id> --as human yourself, in your own terminal, outside Claude Code");
      const r = ackMessage(cwd, id, actor, now);
      if (!r.ok) return fail(r.reason);
      console.log(`acked ${id}`);
      return 0;
    }
    if (sub === "thread" && id) {
      const { messages, acks } = readThread(cwd, id);
      if (!messages.length) return fail(`no thread ${id}`);
      if (a.flags.has("--export")) {
        for (const m of messages) console.log(JSON.stringify({ ...m, body: redactText(m.body) }));
        return 0;
      }
      for (const m of messages) {
        const by = acks.filter((k) => k.ack === m.id).map((k) => k.by);
        console.log(`${m.ts}  ${m.id}  ${m.from} -> ${m.to}  ${m.type}${m.trust === "external" ? " [external]" : ""}${by.length ? `  acked by ${by.join(", ")}` : ""}`);
        console.log(`  ${m.body.split("\n").join("\n  ")}`);
      }
      return 0;
    }
    return fail(`usage:\n${BUS_USAGE}`);
  }

  function bus(sub?: string): number {
    if (sub === "sync") {
      // The publish level comes from the resolved config, which includes --set overrides:
      // a sync that overrides a guard key could publish without the user's say (S1).
      const guardSet = argv.findIndex((x, i) => argv[i - 1] === "--set" && /^(safety|autonomy|features|bus)\./.test(x));
      if (guardSet >= 0) return fail(`bus sync: --set ${argv[guardSet]!.split("=")[0]} isn't allowed here; change it with saw config set`);
      // --push publishes for git, --post for github: saw guard maps each to its autonomy action.
      const transport = ((config.bus ?? {}) as Table).transport;
      const r = syncBus(cwd, config, { publish: a.flags.has(transport === "github" ? "--post" : "--push") }, now);
      for (const n of r.notes) console.log(n);
      console.log(`bus sync: ${r.ok ? "ok" : "failed"} (pulled ${r.pulled}, pushed ${r.pushed})`);
      return r.ok ? 0 : 1;
    }
    if (sub === "prune") {
      const dry = a.flags.has("--dry-run");
      const gone = pruneThreads(cwd, config, now, dry);
      for (const t of gone) console.log(`${dry ? "would prune" : "pruned"} ${t}`);
      console.log(`${gone.length} thread(s)${dry ? " (dry run)" : ""}`);
      return 0;
    }
    return fail(`usage:\n${BUS_USAGE}`);
  }
}
