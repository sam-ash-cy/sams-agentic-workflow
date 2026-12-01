// Plan 02 steps 2, 3, 4, 6 and 7: the thread store (.saw/org/threads/), inbox and ack,
// handoff artifact check, architectural decisions as ADR drafts, escalation up
// reports_to, the secrets scan, trust, export redaction, config and retention.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, DESCRIPTIONS, ENUMS, type Table } from "../../../cli/src/defaults";
import { guardCommand } from "../../../cli/src/guard";
import { run } from "../../../cli/src/main";
import { busMetrics } from "../../../cli/src/metrics";
import { readEvents } from "../../../cli/src/events";
import { addItem, addEvidence, moveItem, setArtifact } from "../src/board";
import { ackMessage, escalationChain, inbox, pruneThreads, readThread, sendMessage, threadsDir } from "../src/bus";
import { busSecretLabels } from "../src/records";
import { prunedThreads } from "../src/transport-fs";
import { itemSchema, messageSchema } from "../src/schemas";
import { redactText, secretLabels } from "../../../cli/src/sanitize";

const ROOT = join(import.meta.dir, "..", "..", "..");
const T0 = new Date("2026-11-29T10:00:00.000Z");
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);
const days = (n: number): Date => new Date(T0.getTime() + n * 86_400_000);

// These tests run inside Claude Code too: clear what who() reads, restore it after.
const ENV_KEYS = ["SAW_ROLE", "SAW_ORIGIN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const role = (id: string, extra = ""): string => `---\nid: ${id}\n${extra}---\n\nThe ${id} role.\n`;

// implementer -> lead -> cto -> human; qa subscribes to topic release; team engineering.
function project(): { dir: string; config: Table } {
  const dir = mkdtempSync(join(tmpdir(), "saw-bus-"));
  writeFileSync(join(dir, "workflow.toml"), "[org]\nenabled = true\n");
  mkdirSync(join(dir, "roles"), { recursive: true });
  mkdirSync(join(dir, "teams"), { recursive: true });
  writeFileSync(join(dir, "roles", "implementer.md"), role("implementer", "team: engineering\nreports_to: lead\n"));
  writeFileSync(join(dir, "roles", "lead.md"), role("lead", "team: engineering\nreports_to: cto\n"));
  writeFileSync(join(dir, "roles", "cto.md"), role("cto"));
  writeFileSync(join(dir, "roles", "qa.md"), role("qa", "subscribes: [release]\n"));
  writeFileSync(join(dir, "teams", "engineering.toml"), 'id = "engineering"\nmembers = ["implementer", "lead"]\nlead = "lead"\nprocess = "mini"\n');
  mkdirSync(join(dir, "processes"), { recursive: true });
  writeFileSync(join(dir, "processes", "mini.toml"), `id = "mini"
[stages.plan]
owner = "lead"
gate = "none"
next = ["build"]
[stages.build]
owner = "implementer"
requires = ["plan"]
gate = "check:test"
next = []
`);
  return { dir, config: { ...DEFAULTS } };
}

const send = (dir: string, config: Table, input: Record<string, unknown>, now = T0, origin?: "internal" | "external") =>
  sendMessage(dir, config, { from: "lead", to: "implementer", type: "request", body: "hello", ...input } as Parameters<typeof sendMessage>[2], { now, ...(origin ? { origin } : {}) });

test("send appends one JSON line to the thread file; thread reads back in timestamp order", () => {
  const { dir, config } = project();
  const first = send(dir, config, { body: "second by time" }, at(5));
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const thread = first.message.thread;
  expect(thread).toMatch(/^thr_/);
  expect(first.message).toMatchObject({ from: "lead", to: "implementer", type: "request", trust: "internal", needs_ack: true, artifacts: [] });
  const earlier = send(dir, config, { thread, type: "reply", from: "implementer", to: "lead", body: "first by time" }, at(1));
  expect(earlier.ok).toBe(true);
  const file = join(threadsDir(dir), `${thread}.jsonl`);
  expect(readFileSync(file, "utf8").trim().split("\n").length).toBe(2);
  expect(readThread(dir, thread).messages.map((m) => m.body)).toEqual(["first by time", "second by time"]);
});

test("send refuses unknown types, recipients and senders", () => {
  const { dir, config } = project();
  expect(send(dir, config, { type: "gossip" })).toMatchObject({ ok: false, reason: expect.stringMatching(/type must be one of/) });
  expect(send(dir, config, { to: "nobody" })).toMatchObject({ ok: false, reason: expect.stringMatching(/no role "nobody"/) });
  expect(send(dir, config, { from: "ghost" })).toMatchObject({ ok: false, reason: expect.stringMatching(/no role "ghost"/) });
  expect(send(dir, config, { to: "team:ghosts" })).toMatchObject({ ok: false, reason: expect.stringMatching(/no team "ghosts"/) });
  expect(send(dir, config, { to: "topic:release" }).ok).toBe(true);
  expect(send(dir, config, { to: "human" }).ok).toBe(true);
});

test("inbox: unacked messages to the role, its team or a subscribed topic; ack clears them", () => {
  const { dir, config } = project();
  send(dir, config, { from: "cto", to: "implementer", body: "direct" });
  send(dir, config, { from: "cto", to: "team:engineering", body: "team" });
  send(dir, config, { from: "cto", to: "topic:release", body: "topic" });
  send(dir, config, { from: "cto", to: "qa", body: "not mine" });
  // A sender never sees its own message in its inbox.
  expect(inbox(dir, config, "cto")).toEqual([]);
  expect(inbox(dir, config, "implementer").map((m) => m.body)).toEqual(["direct", "team"]);
  const qa = inbox(dir, config, "qa").map((m) => m.body);
  expect(qa).toEqual(["topic", "not mine"]);
  const direct = inbox(dir, config, "implementer")[0]!;
  expect(ackMessage(dir, direct.id, "implementer", at(1)).ok).toBe(true);
  expect(inbox(dir, config, "implementer").map((m) => m.body)).toEqual(["team"]);
  // An ack by one team member doesn't clear the message for the other.
  expect(inbox(dir, config, "lead").map((m) => m.body)).toEqual(["team"]);
  expect(ackMessage(dir, "msg_nope", "lead", at(1)).ok).toBe(false);
});

test("acceptance 4: a message holding a secret pattern is refused before it is written", () => {
  const { dir, config } = project();
  const token = ["ghp", "_", "a".repeat(36)].join("");
  const r = send(dir, config, { body: `here is the token ${token}` });
  expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/secret \(GitHub token\)/) });
  expect(existsSync(threadsDir(dir)) ? readdirSync(threadsDir(dir)) : []).toEqual([]);
  expect(secretLabels(`AKIA${"A".repeat(16)}`)).toEqual(["AWS access key"]);
  expect(secretLabels("nothing here")).toEqual([]);
});

test("acceptance 6: external-origin messages cannot be written with trust: internal", () => {
  const { dir, config } = project();
  expect(send(dir, config, { trust: "internal" }, T0, "external")).toMatchObject({ ok: false, reason: expect.stringMatching(/external-origin messages can't be trust: internal/) });
  const ext = send(dir, config, {}, T0, "external");
  expect(ext.ok && ext.message.trust).toBe("external");
  // SAW_ORIGIN=external marks a connector's process the same way, through the CLI too.
  process.env.SAW_ORIGIN = "external";
  expect(run(["msg", "send", "--from", "lead", "--to", "implementer", "--type", "status", "--body", "x", "--trust", "internal"], dir)).toBe(1);
  expect(run(["msg", "send", "--from", "lead", "--to", "implementer", "--type", "status", "--body", "x"], dir)).toBe(0);
});

test("handoff: refused with a missing artifact, accepted when the next stage's requires are there", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const missingFile = send(dir, config, { type: "handoff", item: item.id, artifacts: ["docs/nope.md"] });
  expect(missingFile).toMatchObject({ ok: false, reason: expect.stringMatching(/missing artifact docs\/nope\.md/) });
  const missingName = send(dir, config, { type: "handoff", item: item.id });
  expect(missingName).toMatchObject({ ok: false, reason: expect.stringMatching(/missing artifact "plan" \(stage build requires it\)/) });
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "plan.md"), "# plan\n");
  const named = send(dir, config, { type: "handoff", item: item.id, artifacts: ["plan=docs/plan.md"] });
  expect(named.ok).toBe(true);
  // An artifact recorded on the item counts too.
  setArtifact(dir, item.id, "plan", "docs/plan.md", T0);
  expect(send(dir, config, { type: "handoff", item: item.id }).ok).toBe(true);
  // A path outside the project is never an artifact.
  expect(send(dir, config, { type: "handoff", item: item.id, artifacts: ["../outside.md"] }).ok).toBe(false);
  expect(send(dir, config, { type: "handoff" })).toMatchObject({ ok: false, reason: expect.stringMatching(/handoff needs --item/) });
});

test("an architectural decision becomes an ADR draft in docs/decisions/", () => {
  const { dir, config } = project();
  mkdirSync(join(dir, "docs", "decisions"), { recursive: true });
  writeFileSync(join(dir, "docs", "decisions", "0004-old.md"), "# ADR 0004: old\n");
  const r = sendMessage(dir, config, { from: "lead", to: "team:engineering", type: "decision", body: "Use Postgres for the board.\n\nSQLite can't take concurrent writers.", architectural: true }, { now: T0 });
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.notes.join("\n")).toMatch(/ADR draft docs\/decisions\/0005-use-postgres-for-the-board\.md/);
  const adr = readFileSync(join(dir, "docs", "decisions", "0005-use-postgres-for-the-board.md"), "utf8");
  expect(adr).toContain("# ADR 0005: Use Postgres for the board.");
  expect(adr).toContain("- Status: **proposed**");
  expect(adr).toContain(r.message.id);
  expect(adr).toContain("SQLite can't take concurrent writers.");
  // A plain decision writes no draft.
  const plain = send(dir, config, { type: "decision", body: "tabs over spaces" });
  expect(plain.ok && plain.notes).toEqual([]);
});

test("escalation routes up reports_to, ending at the human inbox", () => {
  const { dir, config } = project();
  const roles = new Map([["implementer", { reports_to: "lead" }], ["lead", { reports_to: "cto" }], ["cto", {}], ["a", { reports_to: "b" }], ["b", { reports_to: "a" }], ["c", { reports_to: "nobody" }]]);
  expect(escalationChain("implementer", roles)).toEqual(["lead", "cto", "human"]);
  expect(escalationChain("cto", roles)).toEqual(["human"]);
  expect(escalationChain("a", roles)).toEqual(["b", "human"]);
  expect(escalationChain("c", roles)).toEqual(["human"]);
  const up = send(dir, config, { from: "implementer", to: "", type: "escalation", body: "stuck on the build" });
  expect(up.ok && up.message.to).toBe("lead");
  const top = send(dir, config, { from: "cto", to: "", type: "escalation", body: "budget call" });
  expect(top.ok && top.message.to).toBe("human");
  expect(inbox(dir, config, "human").map((m) => m.body)).toEqual(["budget call"]);
  expect(run(["msg", "inbox", "--as", "human"], dir)).toBe(0);
});

test("saw msg CLI: send, inbox, ack, thread and the export redaction", () => {
  const { dir } = project();
  expect(run(["msg", "send", "--from", "lead", "--to", "implementer", "--type", "request", "--body", "see C:\\Users\\alice\\notes.txt"], dir)).toBe(0); // saw-sanitize: allow
  const [m] = readdirSync(threadsDir(dir)).map((f) => readThread(dir, f.replace(/\.jsonl$/, "")).messages[0]!);
  expect(run(["msg", "inbox", "--as", "implementer"], dir)).toBe(0);
  expect(run(["msg", "ack", m!.id, "--as", "implementer"], dir)).toBe(0);
  expect(run(["msg", "thread", m!.thread], dir)).toBe(0);
  expect(run(["msg", "thread", "thr_nope"], dir)).toBe(1);
  // Sending as human is owner-only: refused inside Claude Code.
  const saved = process.env.CLAUDECODE;
  process.env.CLAUDECODE = "1";
  try {
    expect(run(["msg", "send", "--from", "human", "--to", "implementer", "--type", "status", "--body", "x"], dir)).toBe(1);
  } finally {
    if (saved === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = saved;
  }
  expect(redactText("mail bob@corp.io from C:\\Users\\alice\\x")).toBe("mail [email] from [path]\\x"); // saw-sanitize: allow
});

test("bus events feed metrics", () => {
  const { dir, config } = project();
  send(dir, config, {});
  send(dir, config, { type: "status", body: "ok" });
  send(dir, config, { body: `AKIA${"B".repeat(16)}` });
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  moveItem(dir, config, item.id, { stage: "build" }, "lead", T0);
  const m = busMetrics(readEvents(dir));
  expect(m.messages).toEqual({ request: 1, status: 1 });
  expect(m.refused).toBe(1);
  expect(m.gate_refusals).toBe(1);
});

test("config: [bus] and [board] keys with defaults, enums and descriptions; bus_github off", () => {
  expect(DEFAULTS.bus).toEqual({ transport: "fs", branch: "saw-org", retention_days: 90 });
  expect(DEFAULTS.board).toEqual({ lease_minutes: 30 });
  expect((DEFAULTS.features as Record<string, unknown>).bus_github).toBe(false);
  expect(((DEFAULTS.autonomy as Table).actions as Table).bus_post).toBe("ask");
  expect(ENUMS["bus.transport"]).toEqual(["fs", "git", "github"]);
  for (const k of ["bus.transport", "bus.branch", "bus.retention_days", "board.lease_minutes", "features.bus_github", "autonomy.actions.bus_post"]) expect(DESCRIPTIONS[k]).toBeTruthy();
  const committed = JSON.parse(readFileSync(join(ROOT, "schema", "workflow.schema.json"), "utf8"));
  expect(committed.properties.bus.properties.retention_days.default).toBe(90);
});

test("the guard treats saw bus sync --push as a push and --post as bus_post", () => {
  const config = { ...DEFAULTS } as Table;
  expect(guardCommand(config, "saw bus sync --push")).toMatchObject({ decision: "deny" });
  expect(guardCommand(config, "saw bus sync --post")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "saw bus sync")).toBeUndefined();
});

test("S1: saw bus sync with --set of a guard key asks, and the CLI refuses it", () => {
  const config = { ...DEFAULTS } as Table;
  expect(guardCommand(config, "saw bus sync --set safety.push=allow --set autonomy.actions.push=allow")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "saw bus sync --set bus.transport=github --set features.bus_github=true")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "saw --set autonomy.actions.bus_post=allow bus sync")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "saw bus sync --set board.lease_minutes=5")).toBeUndefined();
  const { dir } = project();
  for (const key of ["safety.push=allow", "autonomy.actions.push=allow", "features.bus_github=true", "bus.transport=github"]) {
    expect(run(["bus", "sync", "--set", key], dir)).toBe(1);
  }
  expect(run(["bus", "sync", "--set", "board.lease_minutes=5"], dir)).toBe(0);
});

test("retention: threads of done items are pruned after retention_days; 0 turns pruning off", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const open = addItem(dir, config, { title: "y", process: "mini" }, T0);
  const done = send(dir, config, { item: item.id, body: "about done item" });
  const live = send(dir, config, { item: open.id, body: "about open item" });
  const loose = send(dir, config, { body: "no item" });
  expect(done.ok && live.ok && loose.ok).toBe(true);
  moveItem(dir, config, item.id, { state: "cancelled" }, "lead", T0);
  // cancelled isn't done: kept.
  expect(pruneThreads(dir, config, days(200))).toEqual([]);
  const item2 = addItem(dir, config, { title: "z", process: "mini" }, T0);
  const doneMsg = send(dir, config, { item: item2.id, body: "will be pruned" });
  writeFileSync(join(dir, "docs-plan.md"), "x");
  setArtifact(dir, item2.id, "plan", "docs-plan.md", T0);
  moveItem(dir, config, item2.id, { stage: "build" }, "lead", T0);
  addEvidence(dir, item2.id, "test", "pass", T0);
  expect(moveItem(dir, config, item2.id, { state: "done" }, "implementer", T0).ok).toBe(true);
  const off = { ...config, bus: { ...(config.bus as Table), retention_days: 0 } };
  expect(pruneThreads(dir, off, days(200))).toEqual([]);
  expect(pruneThreads(dir, config, days(89))).toEqual([]);
  const thread = doneMsg.ok ? doneMsg.message.thread : "";
  expect(pruneThreads(dir, config, days(91))).toEqual([thread]);
  expect(existsSync(join(threadsDir(dir), `${thread}.jsonl`))).toBe(false);
  expect(readdirSync(threadsDir(dir)).length).toBe(3);
  // A tombstone records the prune, so a peer's copy isn't merged back in.
  expect(Object.keys(prunedThreads(dir))).toEqual([thread]);
});

test("the committed item and message schemas match the code", () => {
  for (const [file, gen] of [["item", itemSchema], ["message", messageSchema]] as const) {
    expect(JSON.parse(readFileSync(join(ROOT, "schema", `${file}.schema.json`), "utf8"))).toEqual(gen());
  }
});

test("a torn last line from a crashed writer doesn't swallow the next append", () => {
  const { dir, config } = project();
  const first = send(dir, config, { body: "first" });
  if (!first.ok) throw new Error(first.reason);
  const file = join(threadsDir(dir), `${first.message.thread}.jsonl`);
  writeFileSync(file, readFileSync(file, "utf8") + '{"id":"msg_torn","ts":"2026');
  expect(send(dir, config, { thread: first.message.thread, body: "second" }, at(1)).ok).toBe(true);
  expect(readThread(dir, first.message.thread).messages.map((m) => m.body)).toEqual(["first", "second"]);
});

test("a record without a valid ts, type or thread isn't a message (the inbox never sees it)", () => {
  const { dir, config } = project();
  const ok = send(dir, config, { body: "good" });
  if (!ok.ok) throw new Error(ok.reason);
  const file = join(threadsDir(dir), `${ok.message.thread}.jsonl`);
  const base = { ...ok.message };
  const bad = [{ ...base, id: "msg_nots0000", ts: undefined }, { ...base, id: "msg_badtype00", type: "gossip" }, { ...base, id: "msg_other000", thread: "thr_other" }];
  writeFileSync(file, readFileSync(file, "utf8") + bad.map((b) => JSON.stringify(b)).join("\n") + "\n");
  expect(readThread(dir, ok.message.thread).messages.map((m) => m.id)).toEqual([ok.message.id]);
  expect(inbox(dir, config, "implementer").map((m) => m.body)).toEqual(["good"]);
});

test("bus-only secret patterns: a JWT or a URL with credentials is refused; saw sanitize's list is unchanged", () => {
  const { dir, config } = project();
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".");
  const url = ["https://", "deploy", ":", "hunter2hunter2", "@", "example.com/repo.git"].join("");
  expect(send(dir, config, { body: `token ${jwt}` })).toMatchObject({ ok: false, reason: expect.stringMatching(/secret \(JWT\)/) });
  expect(send(dir, config, { body: `clone ${url}` })).toMatchObject({ ok: false, reason: expect.stringMatching(/secret \(URL with credentials\)/) });
  expect(busSecretLabels("https://example.com/no-creds and user@example.com")).toEqual([]);
  expect(secretLabels(jwt)).toEqual([]);
});

test("--body-file must be a path inside the project", () => {
  const { dir } = project();
  const outside = join(mkdtempSync(join(tmpdir(), "saw-outside-")), "body.txt");
  writeFileSync(outside, "from outside");
  writeFileSync(join(dir, "body.txt"), "from inside");
  const base = ["msg", "send", "--from", "lead", "--to", "implementer", "--type", "status"];
  expect(run([...base, "--body-file", outside], dir)).toBe(1);
  expect(run([...base, "--body-file", "../body.txt"], dir)).toBe(1);
  expect(run([...base, "--body-file", "body.txt"], dir)).toBe(0);
});

test("msg ack --as human is owner-only, and inside Claude Code --as names only solo", () => {
  const { dir, config } = project();
  const m = send(dir, config, { from: "cto", to: "human", type: "status", body: "fyi" });
  if (!m.ok) throw new Error(m.reason);
  // No terminal in tests: acking as human is refused even outside Claude Code.
  expect(run(["msg", "ack", m.message.id, "--as", "human"], dir)).toBe(1);
  process.env.CLAUDECODE = "1";
  expect(run(["msg", "inbox", "--as", "lead"], dir)).toBe(1);
  expect(run(["msg", "send", "--from", "lead", "--to", "implementer", "--type", "status", "--body", "x"], dir)).toBe(1);
  expect(run(["msg", "inbox"], dir)).toBe(0);
  expect(inbox(dir, config, "human").map((x) => x.id)).toEqual([m.message.id]);
});
