// Plan 02 step 1 and 3: the work board (.saw/org/board/), CAS on rev, leases with an
// injected clock, the state-transition table and the gate check on move.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Table } from "../../../cli/src/defaults";
import { addEvidence, addItem, boardDir, casWrite, claimItem, getItem, listItems, moveItem, releaseItem, setArtifact, transition, TRANSITIONS, withLock, type State } from "../src/board";
import { run } from "../../../cli/src/main";

const T0 = new Date("2026-11-29T10:00:00.000Z");
const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);

// These tests run inside Claude Code too: clear what who() reads, restore it after.
const ENV_KEYS = ["SAW_ROLE", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] as const;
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
  const dir = mkdtempSync(join(tmpdir(), "saw-board-"));
  writeFileSync(join(dir, "workflow.toml"), "[org]\nenabled = true\n");
  // A three-stage process with a check gate, a review gate and a stage that requires an artifact.
  mkdirSync(join(dir, "processes"), { recursive: true });
  writeFileSync(join(dir, "processes", "mini.toml"), `id = "mini"
start = "plan"
[stages.plan]
owner = "solo"
produces = ["plan"]
gate = "none"
next = ["build"]
[stages.build]
owner = "solo"
requires = ["plan"]
gate = "check:test"
next = ["review"]
[stages.review]
owner = "solo"
gate = "review:solo"
next = []
`);
  return { dir, config: { ...DEFAULTS } };
}

test("the state-transition table: every (from, action) pair is allowed or refused as listed", () => {
  const table: [State, string, State | undefined][] = [
    ["ready", "claim", "claimed"],
    ["claimed", "claim", undefined],
    ["done", "claim", undefined],
    ["claimed", "release", "ready"],
    ["ready", "release", undefined],
    ["claimed", "expire", "ready"],
    ["ready", "expire", undefined],
    ["ready", "block", "blocked"],
    ["claimed", "block", "blocked"],
    ["blocked", "unblock", "ready"],
    ["ready", "unblock", undefined],
    ["claimed", "wait_human", "waiting_human"],
    ["waiting_human", "resume", "ready"],
    ["claimed", "finish", "done"],
    ["blocked", "finish", undefined],
    ["ready", "cancel", "cancelled"],
    ["waiting_human", "cancel", "cancelled"],
    ["done", "cancel", undefined],
    ["cancelled", "unblock", undefined],
  ];
  for (const [from, action, to] of table) expect([from, action, transition(from, action)]).toEqual([from, action, to]);
  // The table names every action it allows.
  expect(Object.keys(TRANSITIONS).sort()).toEqual(["block", "cancel", "claim", "expire", "finish", "release", "resume", "unblock", "wait_human"]);
});

test("add writes one JSON file per item with rev 1 and the process start stage", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "Login page", process: "mini" }, T0);
  expect(item.id).toMatch(/^itm_[0-9a-z]+$/);
  expect(item).toMatchObject({ rev: 1, kind: "item", process: "mini", stage: "plan", owner: "solo", state: "ready", claimed_by: null, lease_until: null });
  const file = join(boardDir(dir), `${item.id}.json`);
  expect(JSON.parse(readFileSync(file, "utf8")).title).toBe("Login page");
  expect(addItem(dir, config, { title: "Auth", kind: "epic", process: "mini" }, T0).id).toMatch(/^epc_/);
  expect(listItems(dir, T0).length).toBe(2);
});

test("casWrite refuses a stale rev and bumps rev on success", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const ok = casWrite(dir, { ...item, priority: 1 }, 1, T0);
  expect(ok.ok).toBe(true);
  expect(getItem(dir, item.id)!.rev).toBe(2);
  const stale = casWrite(dir, { ...item, priority: 3 }, 1, T0);
  expect(stale).toEqual({ ok: false, reason: `${item.id} changed (rev 2, expected 1)` });
  expect(getItem(dir, item.id)!.priority).toBe(1);
});

test("claim takes a lease; a second claimer loses; release needs the holder", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const a = claimItem(dir, item.id, "implementer", 30, T0);
  expect(a.ok && a.item).toMatchObject({ state: "claimed", claimed_by: "implementer", lease_until: minutes(30).toISOString() });
  const b = claimItem(dir, item.id, "qa", 30, minutes(1));
  expect(b.ok).toBe(false);
  expect(!b.ok && b.reason).toMatch(/claimed by implementer until/);
  expect(releaseItem(dir, item.id, "qa", minutes(2)).ok).toBe(false);
  expect(releaseItem(dir, item.id, "implementer", minutes(2)).ok).toBe(true);
  expect(getItem(dir, item.id)).toMatchObject({ state: "ready", claimed_by: null, lease_until: null });
});

test("acceptance 2: an expired lease returns the item to ready", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  expect(claimItem(dir, item.id, "implementer", 30, T0).ok).toBe(true);
  expect(listItems(dir, minutes(29))[0]!.state).toBe("claimed");
  const after = listItems(dir, minutes(31))[0]!;
  expect(after).toMatchObject({ state: "ready", claimed_by: null, lease_until: null });
  expect(getItem(dir, item.id, minutes(31))).toMatchObject({ state: "ready", claimed_by: null });
  // A read computes the expiry in memory and writes nothing: the file still holds rev 2.
  expect(getItem(dir, item.id)).toMatchObject({ rev: 2, state: "claimed" });
  // The next write persists it, so a new claimer wins.
  const qa = claimItem(dir, item.id, "qa", 30, minutes(32));
  expect(qa.ok && qa.item).toMatchObject({ rev: 3, state: "claimed", claimed_by: "qa" });
});

test("acceptance 3: move to the next stage is refused until the gate passes, naming the missing evidence", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  // plan -> build: plan's gate is none, but build requires the plan artifact.
  const noPlan = moveItem(dir, config, item.id, { stage: "build" }, "solo", T0);
  expect(!noPlan.ok && noPlan.reason).toMatch(/build requires artifact "plan"/);
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "plan.md"), "# plan\n");
  expect(setArtifact(dir, item.id, "plan", "docs/plan.md", T0).ok).toBe(true);
  expect(moveItem(dir, config, item.id, { stage: "build" }, "solo", T0).ok).toBe(true);
  // build -> review: gate check:test.
  const refused = moveItem(dir, config, item.id, { stage: "review" }, "solo", T0);
  expect(refused.ok).toBe(false);
  expect(!refused.ok && refused.reason).toContain('gate check:test of stage build has not passed: missing evidence "test" pass');
  expect(addEvidence(dir, item.id, "test", "fail", T0).ok).toBe(true);
  expect(!moveItem(dir, config, item.id, { stage: "review" }, "solo", T0).ok).toBe(true);
  expect(addEvidence(dir, item.id, "test", "pass", T0).ok).toBe(true);
  expect(moveItem(dir, config, item.id, { stage: "review" }, "solo", T0).ok).toBe(true);
  // review is the last stage: done needs its review gate.
  const notDone = moveItem(dir, config, item.id, { state: "done" }, "solo", T0);
  expect(!notDone.ok && notDone.reason).toContain('missing evidence "review:solo" pass');
  addEvidence(dir, item.id, "review:solo", "pass", T0, "solo");
  const done = moveItem(dir, config, item.id, { state: "done" }, "solo", T0);
  expect(done.ok && done.item.state).toBe("done");
});

test("move refuses a stage that isn't next, and a claim held by someone else", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  const skip = moveItem(dir, config, item.id, { stage: "review" }, "solo", T0);
  expect(!skip.ok && skip.reason).toMatch(/plan can only move to build/);
  claimItem(dir, item.id, "implementer", 30, T0);
  const other = moveItem(dir, config, item.id, { state: "blocked" }, "qa", T0);
  expect(!other.ok && other.reason).toMatch(/claimed by implementer/);
  expect(moveItem(dir, config, item.id, { state: "blocked" }, "implementer", T0).ok).toBe(true);
});

test("saw board CLI: add, list, show, claim, move and release", () => {
  const { dir } = project();
  expect(run(["board", "add", "Login page", "--process", "mini"], dir)).toBe(0);
  const [item] = listItems(dir, new Date());
  expect(item).toBeTruthy();
  expect(run(["board", "list"], dir)).toBe(0);
  expect(run(["board", "show", item!.id], dir)).toBe(0);
  expect(run(["board", "show", "itm_nope"], dir)).toBe(1);
  expect(run(["board", "claim", item!.id, "--as", "implementer"], dir)).toBe(0);
  expect(run(["board", "claim", item!.id, "--as", "qa"], dir)).toBe(1);
  expect(run(["board", "move", item!.id, "review", "--as", "implementer"], dir)).toBe(1);
  expect(run(["board", "release", item!.id, "--as", "implementer"], dir)).toBe(0);
  expect(run(["board", "move", item!.id, "--state", "cancelled"], dir)).toBe(0);
  expect(getItem(dir, item!.id)!.state).toBe("cancelled");
});

test("SAW_ROLE pins who acts: --as can't claim as another role", () => {
  const { dir } = project();
  run(["board", "add", "x", "--process", "mini"], dir);
  const [item] = listItems(dir, new Date());
  process.env.SAW_ROLE = "implementer";
  expect(run(["board", "claim", item!.id, "--as", "qa"], dir)).toBe(1);
  expect(run(["board", "claim", item!.id], dir)).toBe(0);
  expect(getItem(dir, item!.id)!.claimed_by).toBe("implementer");
});

test("human evidence is owner-only: refused inside Claude Code", () => {
  const { dir } = project();
  run(["board", "add", "x", "--process", "mini"], dir);
  const [item] = listItems(dir, new Date());
  const saved = process.env.CLAUDECODE;
  process.env.CLAUDECODE = "1";
  try {
    expect(run(["board", "evidence", item!.id, "human", "pass"], dir)).toBe(1);
  } finally {
    if (saved === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = saved;
  }
  expect(run(["board", "evidence", item!.id, "test", "pass"], dir)).toBe(0);
  expect(getItem(dir, item!.id)!.evidence.map((e) => e.check)).toEqual(["test"]);
});

test("a corrupt item file is reported, not crashed on", () => {
  const { dir, config } = project();
  addItem(dir, config, { title: "x", process: "mini" }, T0);
  writeFileSync(join(boardDir(dir), "itm_bad.json"), "{not json");
  expect(listItems(dir, T0).length).toBe(1);
  expect(existsSync(join(boardDir(dir), "itm_bad.json"))).toBe(true);
});

test("a review gate counts only evidence recorded by that role", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "mini", stage: "review" }, T0);
  expect(addEvidence(dir, item.id, "review:solo", "pass", T0, "implementer").ok).toBe(true);
  const refused = moveItem(dir, config, item.id, { state: "done" }, "solo", T0);
  expect(!refused.ok && refused.reason).toContain('missing evidence "review:solo" pass by solo');
  expect(addEvidence(dir, item.id, "review:solo", "pass", T0, "solo").ok).toBe(true);
  expect(moveItem(dir, config, item.id, { state: "done" }, "solo", T0).ok).toBe(true);
});

test("inside Claude Code with no SAW_ROLE, who acts is solo, and --as can name only solo", () => {
  const { dir } = project();
  run(["board", "add", "x", "--process", "mini"], dir);
  const [item] = listItems(dir, new Date());
  process.env.CLAUDECODE = "1";
  expect(run(["board", "claim", item!.id, "--as", "qa"], dir)).toBe(1);
  expect(run(["board", "claim", item!.id, "--as", "human"], dir)).toBe(1);
  expect(run(["board", "claim", item!.id], dir)).toBe(0);
  expect(getItem(dir, item!.id)!.claimed_by).toBe("solo");
  expect(run(["board", "release", item!.id, "--as", "solo"], dir)).toBe(0);
});

test("withLock: a lock whose holder is alive isn't broken for its age", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-lock-"));
  const path = join(dir, "x.json");
  writeFileSync(`${path}.lock`, `${process.pid} held`);
  // Five minutes: far past the old 10s cutoff, short of the pid-reuse fallback.
  const old = new Date(Date.now() - 5 * 60_000);
  utimesSync(`${path}.lock`, old, old);
  expect(() => withLock(path, () => 1, { waitMs: 300 })).toThrow(/locked by another saw/);
  expect(readFileSync(`${path}.lock`, "utf8")).toBe(`${process.pid} held`);
});

test("withLock: a lock whose holder pid is dead is broken at once", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-lock-"));
  const path = join(dir, "x.json");
  const dead = spawnSync(process.execPath, ["-e", "0"], { timeout: 20_000, stdio: "ignore" }).pid;
  writeFileSync(`${path}.lock`, `${dead} gone`);
  expect(withLock(path, () => 42, { waitMs: 300 })).toBe(42);
  expect(existsSync(`${path}.lock`)).toBe(false);
  // Nothing is left behind from the break.
  expect(readdirSync(dir)).toEqual([]);
});

test("addItem leaves no temp file behind", () => {
  const { dir, config } = project();
  addItem(dir, config, { title: "x", process: "mini" }, T0);
  expect(readdirSync(boardDir(dir)).filter((f) => !f.endsWith(".json"))).toEqual([]);
});

test("D2: addItem and updates refuse what validItem would reject, so no item vanishes", () => {
  const { dir, config } = project();
  expect(() => addItem(dir, config, { title: "two\nlines", process: "mini" }, T0)).toThrow();
  expect(() => addItem(dir, config, { title: "x", process: "mini", accept: ["a".repeat(1001)] }, T0)).toThrow();
  expect(() => addItem(dir, config, { title: "x", process: "mini", kind: "toString" as never }, T0)).toThrow(/kind/);
  expect(listItems(dir, T0)).toEqual([]);
  const item = addItem(dir, config, { title: "x", process: "mini" }, T0);
  expect(claimItem(dir, item.id, "", 30, T0).ok).toBe(false);
  expect(claimItem(dir, item.id, "a\nb", 30, T0).ok).toBe(false);
  expect(getItem(dir, item.id)?.rev).toBe(1);
  expect(listItems(dir, T0).map((i) => i.id)).toEqual([item.id]);
  // The CLI refuses the same inputs.
  expect(run(["board", "add", "x", "--process", "mini", "--kind", "toString"], dir)).toBe(1);
  expect(run(["board", "add", "two\nlines", "--process", "mini"], dir)).toBe(1);
  expect(run(["board", "claim", item.id, "--as", ""], dir)).toBe(1);
  expect(listItems(dir, T0).map((i) => i.id)).toEqual([item.id]);
});
