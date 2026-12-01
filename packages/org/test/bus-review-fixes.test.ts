// Plan 02 review findings D3-D6 and S2-S6: each has a test here (S1 and D2 live in
// bus.test.ts and board.test.ts).

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Table } from "../../../cli/src/defaults";
import { guardCommand } from "../../../cli/src/guard";
import { run } from "../../../cli/src/main";
import { addItem, withLock, type Item } from "../src/board";
import { pruneThreads, sendMessage } from "../src/bus";
import type { Process } from "../src/process";
import { acceptRemoteItem, acceptRemoteRecords, skipsHumanGate } from "../src/transport-git";
import { fakeGitHub, githubTransport } from "../src/transport-github";

const T0 = new Date("2026-11-29T10:00:00.000Z");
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

function project(): { dir: string; config: Table } {
  const dir = mkdtempSync(join(tmpdir(), "saw-busfix-"));
  writeFileSync(join(dir, "workflow.toml"), "[org]\nenabled = true\n");
  mkdirSync(join(dir, "roles"), { recursive: true });
  for (const r of ["lead", "implementer"]) writeFileSync(join(dir, "roles", `${r}.md`), `---\nid: ${r}\n---\n\nThe ${r} role.\n`);
  mkdirSync(join(dir, "processes"), { recursive: true });
  writeFileSync(join(dir, "processes", "mini.toml"), 'id = "mini"\n[stages.plan]\nowner = "lead"\ngate = "none"\nnext = ["build"]\n[stages.build]\nowner = "implementer"\ngate = "none"\nnext = []\n');
  return { dir, config: { ...DEFAULTS } };
}

// plan -> review (human gate) -> build.
const GATED = { id: "g", start: "plan", stages: {
  plan: { owner: "lead", gate: "none", next: ["review"] },
  review: { owner: "lead", gate: "human", next: ["build"] },
  build: { owner: "implementer", gate: "none", next: [] },
} } as unknown as Process;

const item = (over: Partial<Item> = {}): Item => ({
  id: "itm_20261129aaaaaa", rev: 1, kind: "item", parent: null, title: "x", process: "g", stage: "plan", owner: "lead",
  priority: 2, state: "ready", accept: [], artifacts: {}, evidence: [], budget: { tokens: 0, usd: 0 },
  claimed_by: null, lease_until: null, created: T0.toISOString(), updated: T0.toISOString(), ...over,
});
const human = { check: "human", result: "pass" as const, at: T0.toISOString(), by: "human" };

test("D3: a peer's higher rev keeps the owner's own human evidence", () => {
  const mine = item({ stage: "review", evidence: [human] });
  const theirs = item({ rev: 5, stage: "review", evidence: [] });
  expect(acceptRemoteItem(theirs, mine, GATED)?.evidence).toEqual([human]);
});

test("S3: a peer copy past a human gate this copy hasn't passed is refused", () => {
  const mine = item({ stage: "review" });
  expect(acceptRemoteItem(item({ rev: 9, stage: "build" }), mine, GATED)).toBeUndefined();
  expect(skipsHumanGate(GATED, item(), item({ stage: "build" }))).toBe(true);
  expect(skipsHumanGate(GATED, undefined, item({ stage: "build" }))).toBe(true);
  expect(skipsHumanGate(GATED, item(), item({ stage: "review" }))).toBe(false);
  // Passed here: the peer may move on.
  expect(acceptRemoteItem(item({ rev: 9, stage: "build" }), item({ stage: "review", evidence: [human] }), GATED)?.stage).toBe("build");
  // Finishing at the gated stage skips it too.
  expect(skipsHumanGate(GATED, mine, item({ stage: "review", state: "done" }))).toBe(true);
});

test("S4: a peer's ack by human is dropped", () => {
  const ack = { ack: "msg_20261129aaaaaa", by: "human", ts: T0.toISOString() };
  const roleAck = { ...ack, by: "lead" };
  expect(acceptRemoteRecords([ack, roleAck], "thr_x")).toEqual([roleAck]);
});

test("D4: a lock is released only by its holder, and a live holder's lock is never broken", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-lock-"));
  const path = join(dir, "f");
  withLock(path, () => {
    // Someone else's lock appears (broken as stale and retaken meanwhile).
    writeFileSync(`${path}.lock`, `${process.pid} other`);
  });
  expect(readFileSync(`${path}.lock`, "utf8")).toBe(`${process.pid} other`);
  // That lock's holder (this live pid) is never broken: a second taker times out.
  expect(() => withLock(path, () => 1, { waitMs: 200 })).toThrow(/locked/);
});

test("D5: a send to a pruned thread is refused, not silently lost", () => {
  const { dir, config } = project();
  const it = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const first = sendMessage(dir, config, { from: "lead", to: "implementer", type: "request", body: "a", item: it.id }, { now: T0 });
  expect(first.ok).toBe(true);
  const thread = first.ok ? first.message.thread : "";
  // Cancel isn't done; mark the item done via a fresh one-stage finish.
  writeFileSync(join(dir, ".saw", "org", "pruned.json"), JSON.stringify({ [thread]: T0.toISOString() }));
  const again = sendMessage(dir, config, { from: "lead", to: "implementer", type: "request", body: "b", thread }, { now: T0 });
  expect(again.ok).toBe(false);
  expect(pruneThreads(dir, config, T0)).toEqual([]);
});

test("D6: a rejected github comment doesn't block the real record; pruned threads aren't posted", () => {
  const { dir } = project();
  const config = { ...DEFAULTS, features: { ...(DEFAULTS.features as Table), bus_github: true }, autonomy: { ...(DEFAULTS.autonomy as Table), actions: { ...((DEFAULTS.autonomy as Table).actions as Table), bus_post: "allow" } } } as Table;
  const sent = sendMessage(dir, config, { from: "lead", to: "implementer", type: "request", body: "real" }, { now: T0 });
  expect(sent.ok).toBe(true);
  const m = sent.ok ? sent.message : undefined!;
  const gh = fakeGitHub();
  const n = gh.createIssue(`saw-org: ${m.thread}`, "");
  // A forged ack (dropped on pull) for the real message: must not mark it as already there.
  gh.comment(n, "saw bus record\n\n```json\n" + JSON.stringify({ ack: m.id, by: "lead", ts: T0.toISOString() }) + "\n```\n");
  const r = githubTransport(dir, config, gh).sync({ publish: true });
  expect(r.ok).toBe(true);
  expect(gh.posted().some((b) => b.includes(m.id) && b.includes("real"))).toBe(true);
});

test("S2: an inline SAW_ROLE or CLAUDECODE on a saw bus command asks", () => {
  const config = { ...DEFAULTS } as Table;
  expect(guardCommand(config, "SAW_ROLE=reviewer saw board evidence itm_1 review:reviewer pass")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "env CLAUDECODE= saw msg ack msg_1 --as human")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "$env:SAW_ROLE='lead'; saw board claim itm_1")).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "saw board list")).toBeUndefined();
});

test("plan 03 H2: unsetting or clearing the identity variables for a saw bus command asks", () => {
  const config = { ...DEFAULTS } as Table;
  for (const c of [
    "env -u CLAUDECODE saw msg ack msg_1 --as human",
    "env --unset=SAW_ROLE saw board claim itm_1",
    "unset CLAUDECODE; saw board evidence itm_1 review:human pass",
    "env -i PATH=/usr/bin saw msg send lead hi --from human",
    "Remove-Item Env:CLAUDECODE; saw bus sync",
    "[Environment]::SetEnvironmentVariable('SAW_ROLE', $null); saw org tick",
  ]) expect(guardCommand(config, c)).toMatchObject({ decision: "ask" });
  expect(guardCommand(config, "env | sort; saw board list")).toBeUndefined();
});

test("plan 03 H1: saw org tick|run starts sessions, so it follows the spawn rules and refuses runner --set", () => {
  const on = { ...DEFAULTS, features: { ...(DEFAULTS.features as Table), parallel_sessions: true, worktrees: true }, autonomy: { level: "auto", actions: { spawn_sessions: "allow" } } } as Table;
  expect(guardCommand(on, "saw org tick")).toBeUndefined();
  expect(guardCommand(on, "saw org status")).toBeUndefined();
  expect(guardCommand({ ...on, features: { parallel_sessions: false } }, "saw org run")).toMatchObject({ decision: "deny" });
  expect(guardCommand({ ...on, autonomy: { actions: { spawn_sessions: "never" } } }, "saw org tick")).toMatchObject({ decision: "deny" });
  expect(guardCommand({ ...on, autonomy: { actions: { spawn_sessions: "ask" } } }, "saw org run --ticks 2")).toMatchObject({ decision: "ask" });
  expect(guardCommand(on, "saw org tick --set runners.session.enabled=true")).toMatchObject({ decision: "ask" });
  expect(guardCommand(on, "saw --set features.parallel_sessions=true org run")).toMatchObject({ decision: "ask" });
});

test("plan 03 H3: a peer copy is judged by this copy's process; a changed or unknown process is refused", () => {
  const mine = item({ stage: "review" });
  // The peer renames the process to one with no gate: refused.
  expect(acceptRemoteItem(item({ rev: 9, stage: "build", process: "open" }), mine, GATED)).toBeUndefined();
  // No process to judge by: refused.
  expect(acceptRemoteItem(item({ rev: 9 }), mine, undefined)).toBeUndefined();
  expect(acceptRemoteItem(item({ rev: 9 }), undefined, undefined)).toBeUndefined();
  expect(acceptRemoteItem(item({ rev: 9 }), mine, GATED)?.rev).toBe(9);
});

test("S6: --body-file through a symlink out of the project is refused", () => {
  const { dir } = project();
  const outside = mkdtempSync(join(tmpdir(), "saw-out-"));
  writeFileSync(join(outside, "secret.txt"), "outside");
  try {
    symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt"));
  } catch {
    return; // No symlink rights (Windows without developer mode): nothing to test.
  }
  expect(run(["msg", "send", "--to", "implementer", "--type", "request", "--from", "lead", "--body-file", "link.txt"], dir)).toBe(1);
});
