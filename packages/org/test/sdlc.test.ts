// Plan 04 (dev team and SDLC, PR A): the agents as role files, the engineering pack,
// the sdlc process with tier -> stage selection, rework with max_rework escalation,
// escalation to the common manager, and saw org standup.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Table } from "../../../cli/src/defaults";
import { DEFAULTS, DESCRIPTIONS } from "../../../cli/src/defaults";
import { isOrgCommand } from "../../../cli/src/org-gate";
import { addEvidence, addItem, getItem, moveItem, updateItem } from "../src/board";
import { readThread, sendMessage } from "../src/bus";
import { orgLint } from "../src/commands";
import { nextStages, ownerFor, stagesForTier } from "../src/process";
import { parseRole } from "../src/role";
import { mistakesPath, reworkItem } from "../src/rework";
import { loadOrg } from "../src/scope";
import { standup } from "../src/standup";

const ROOT = join(import.meta.dir, "..", "..", "..");
const PACK = join(ROOT, "packages", "org", "templates", "packs", "engineering");
const T0 = new Date("2026-12-01T09:00:00.000Z");
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);

const ENV_KEYS = ["SAW_ROLE", "SAW_ORIGIN", "SAW_HOME", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  // Keep the real ~/.saw out of every load.
  process.env.SAW_HOME = mkdtempSync(join(tmpdir(), "saw-sdlc-home-"));
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function project(): { dir: string; config: Table } {
  const dir = mkdtempSync(join(tmpdir(), "saw-sdlc-"));
  const config = { org: { enabled: true, default_process: "sdlc" }, sdlc: { max_rework: 2 } } as unknown as Table;
  put(join(dir, "workflow.toml"), "[org]\nenabled = true\n");
  return { dir, config };
}

const sdlc = (dir: string, config: Table) => loadOrg(dir, config).processes.get("sdlc")!.value;

// ---- Step 1: the agents are role files --------------------------------------

test("every agents/*.md parses as a role file and stays a Claude Code agent", () => {
  const files = readdirSync(join(ROOT, "agents")).filter((f) => f.endsWith(".md"));
  expect(files.length).toBeGreaterThanOrEqual(6);
  for (const f of files) {
    const text = readFileSync(join(ROOT, "agents", f), "utf8");
    const id = f.slice(0, -3);
    const r = parseRole(text, id);
    expect(r.id).toBe(id);
    // Claude Code still needs these.
    expect(text).toMatch(new RegExp(`^name: ${id}$`, "m"));
    expect(text).toMatch(/^description: /m);
    expect(r.reports_to).toBeTruthy();
    expect(r.team).toBe("engineering");
  }
});

test("a role file's name must match its id", () => {
  expect(() => parseRole("---\nid: qa\nname: other\n---\nx\n", "qa")).toThrow(/name/);
  expect(parseRole("---\nid: qa\nname: qa\nmaxTurns: 20\nrole: review\n---\nx\n", "qa").id).toBe("qa");
  expect(() => parseRole("---\nid: qa\nmaxTurns: lots\n---\nx\n", "qa")).toThrow(/maxTurns/);
});

test("the built-in scope loads the agents and the engineering pack", () => {
  const { dir, config } = project();
  const org = loadOrg(dir, config);
  for (const id of ["implementer", "code-reviewer", "security-reviewer", "ui-verifier", "researcher", "product-owner", "architect", "tech-lead", "qa-engineer", "tech-writer", "release-manager"]) {
    expect(org.roles.get(id)?.files[0]?.scope).toBe("builtin");
  }
  expect(org.teams.has("engineering")).toBe(true);
  expect(org.teams.has("engineering-core")).toBe(true);
  expect(org.processes.has("sdlc")).toBe(true);
  expect(org.problems).toEqual([]);
});

// ---- Step 2: the new roles ---------------------------------------------------

test("the plan's role table: reports_to and runner for each pack role", () => {
  const { dir, config } = project();
  const roles = loadOrg(dir, config).roles;
  const want: Record<string, [string, string]> = {
    "product-owner": ["human", "session"],
    architect: ["product-owner", "session"],
    "tech-lead": ["architect", "session"],
    implementer: ["tech-lead", "worktree"],
    "qa-engineer": ["tech-lead", "session"],
    "code-reviewer": ["tech-lead", "subagent"],
    "security-reviewer": ["tech-lead", "subagent"],
    "ui-verifier": ["qa-engineer", "subagent"],
    "tech-writer": ["tech-lead", "session"],
    "release-manager": ["product-owner", "session"],
  };
  for (const [id, [boss, runner]] of Object.entries(want)) {
    const r = roles.get(id)!.role;
    expect([id, r.reports_to]).toEqual([id, boss]);
    expect([id, r.runner]).toEqual([id, runner]);
  }
  // release-manager opens PRs only on ask, and never commits to main unasked.
  expect(roles.get("release-manager")!.role.autonomy?.open_pr).toBe("ask");
});

test("one eval case per new role", () => {
  for (const id of ["product-owner", "architect", "tech-lead", "qa-engineer", "tech-writer", "release-manager"]) {
    const dir = join(ROOT, "evals", `role-${id}`);
    expect([id, existsSync(join(dir, "prompt.md"))]).toEqual([id, true]);
    expect([id, readdirSync(join(dir, "graders")).length > 0]).toEqual([id, true]);
  }
});

test("saw org lint passes, and every consumes has an upstream produces", () => {
  const { dir, config } = project();
  expect(orgLint(dir, config)).toEqual([]);
  const roles = loadOrg(dir, config).roles;
  const produced = new Set([...roles.values()].flatMap((c) => c.role.produces ?? []));
  for (const c of roles.values()) for (const need of c.role.consumes ?? []) expect([c.id, need, produced.has(need)]).toEqual([c.id, need, true]);
});

test("lint flags a consumes nobody produces", () => {
  const { dir, config } = project();
  put(join(dir, "roles", "orphan.md"), "---\nid: orphan\nconsumes: [moonbeams]\n---\nx\n");
  expect(orgLint(dir, config).some((l) => /orphan.*moonbeams/.test(l))).toBe(true);
});

// ---- Step 3: the sdlc process and tier selection ------------------------------

test("tier -> stage selection table", () => {
  const { dir, config } = project();
  const p = sdlc(dir, config);
  expect(stagesForTier(p, "trivial")).toEqual(["build", "verify", "release"]);
  expect(stagesForTier(p, "standard")).toEqual(["plan", "build", "verify", "review", "document", "release"]);
  expect(stagesForTier(p, "complex")).toEqual(["discover", "design", "plan", "build", "verify", "review", "document", "release"]);
  expect(stagesForTier(p, "critical")).toEqual(["discover", "design", "risk", "plan", "build", "verify", "review", "document", "release"]);
});

test("default gates: brief, design and release are human", () => {
  const { dir, config } = project();
  const p = sdlc(dir, config);
  expect(p.stages.discover!.gate).toBe("human");
  expect(p.stages.design!.gate).toBe("human");
  expect(p.stages.release!.gate).toBe("human");
});

test("trivial and standard default to the three-role team", () => {
  const { dir, config } = project();
  const p = sdlc(dir, config);
  const owners = (tier: string) => new Set(stagesForTier(p, tier).map((s) => ownerFor(p.stages[s]!, tier)));
  expect([...owners("trivial")].every((o) => ["tech-lead", "implementer", "code-reviewer"].includes(o))).toBe(true);
  expect([...owners("standard")].every((o) => ["tech-lead", "implementer", "code-reviewer"].includes(o))).toBe(true);
  expect(owners("complex").has("qa-engineer")).toBe(true);
});

test("parity with sdlc-v1: each tier passes the same v1 gate checks", () => {
  const { dir, config } = project();
  const org = loadOrg(dir, config);
  const v1 = org.processes.get("sdlc-v1")!.value;
  const v2 = sdlc(dir, config);
  const checks = (p: typeof v1, tier: string) =>
    // v2's review:code-reviewer gate stands for v1's check:code_review.
    new Set(stagesForTier(p, tier).map((s) => p.stages[s]!.gate ?? "none").map((g) => (g === "review:code-reviewer" ? "check:code_review" : g)).filter((g) => g.startsWith("check:")));
  for (const tier of ["trivial", "standard", "complex", "critical"]) {
    for (const c of checks(v1, tier)) expect([tier, c, checks(v2, tier).has(c)]).toEqual([tier, c, true]);
  }
});

test("an item walks only its tier's stages", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "fix typo", process: "sdlc", tier: "trivial" }, T0);
  expect(item.stage).toBe("build");
  expect(item.owner).toBe("implementer");
  expect(nextStages(sdlc(dir, config), "build", "trivial")).toEqual(["verify"]);
  addEvidence(dir, item.id, "test", "pass", at(1));
  const moved = moveItem(dir, config, item.id, { stage: "verify" }, "implementer", at(2));
  expect(moved.ok).toBe(true);
  if (moved.ok) expect(moved.item.owner).toBe("code-reviewer");
  const std = addItem(dir, config, { title: "feature", process: "sdlc", tier: "standard" }, T0);
  expect(std.stage).toBe("plan");
  expect(std.owner).toBe("tech-lead");
});

test("an item can't move to a stage outside its tier", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "feature", process: "sdlc", tier: "standard" }, T0);
  addEvidence(dir, item.id, "test", "pass", at(1));
  moveItem(dir, config, item.id, { stage: "build" }, "tech-lead", at(1));
  addEvidence(dir, item.id, "test", "pass", at(2));
  moveItem(dir, config, item.id, { stage: "verify" }, "implementer", at(3));
  const r = moveItem(dir, config, item.id, { stage: "risk" }, "implementer", at(4));
  expect(r.ok).toBe(false);
});

// ---- Step 4: rework and max_rework ------------------------------------------

function atVerify(dir: string, config: Table) {
  const item = addItem(dir, config, { title: "feature", process: "sdlc", tier: "standard" }, T0);
  moveItem(dir, config, item.id, { stage: "build" }, "tech-lead", at(1));
  addEvidence(dir, item.id, "test", "pass", at(2));
  moveItem(dir, config, item.id, { stage: "verify" }, "implementer", at(3));
  return item.id;
}

test("a failing test at verify returns the item to build with the failure attached", () => {
  const { dir, config } = project();
  const id = atVerify(dir, config);
  const r = reworkItem(dir, config, id, { by: "code-reviewer", findings: "test foo fails: expected 1, got 2" }, at(4));
  // At standard the three-role team's code-reviewer owns verify.
  expect(r.ok).toBe(true);
  const item = getItem(dir, id)!;
  expect(item.stage).toBe("build");
  expect(item.rework).toBe(1);
  if (!r.ok) return;
  const thread = readThread(dir, r.message.thread).messages;
  expect(thread.at(-1)!.type).toBe("review");
  expect(thread.at(-1)!.to).toBe("implementer");
  expect(thread.at(-1)!.body).toMatch(/expected 1, got 2/);
});

test("each rework writes a ledger entry for the stage sent back; the same fingerprint escalates", () => {
  const { dir, config } = project();
  const id = atVerify(dir, config);
  expect(reworkItem(dir, config, id, { by: "code-reviewer", findings: "test foo fails" }, at(4)).ok).toBe(true);
  const lines = readFileSync(mistakesPath(dir), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines[0]).toMatchObject({ item: id, stage: "build", from: "verify" });
  expect(typeof lines[0].fingerprint).toBe("string");
  addEvidence(dir, id, "test", "pass", at(5));
  moveItem(dir, config, id, { stage: "verify" }, "implementer", at(6));
  const again = reworkItem(dir, config, id, { by: "code-reviewer", findings: "test  foo   FAILS" }, at(7));
  expect(again.ok).toBe(true);
  expect(getItem(dir, id)!.state).toBe("waiting_human");
});

test("after max_rework loops the item escalates to the human", () => {
  const { dir, config } = project();
  const id = atVerify(dir, config);
  for (let n = 0; n < 2; n++) {
    expect(reworkItem(dir, config, id, { by: "code-reviewer", findings: `failure in ${["alpha", "beta"][n]}` }, at(10 + n * 3)).ok).toBe(true);
    addEvidence(dir, id, "test", "pass", at(11 + n * 3));
    moveItem(dir, config, id, { stage: "verify" }, "implementer", at(12 + n * 3));
  }
  const r = reworkItem(dir, config, id, { by: "code-reviewer", findings: "failure in gamma" }, at(30));
  expect(r.ok).toBe(true);
  const item = getItem(dir, id)!;
  expect(item.state).toBe("waiting_human");
  expect(item.stage).toBe("verify");
  if (r.ok) expect(r.message.type).toBe("escalation");
  if (r.ok) expect(r.message.to).toBe("human");
});

test("rework only from a stage that can send work back, and only by its owner or gate role", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "feature", process: "sdlc", tier: "standard" }, T0);
  expect(reworkItem(dir, config, item.id, { by: "tech-lead", findings: "x" }, at(1)).ok).toBe(false);
  const id = atVerify(dir, config);
  expect(reworkItem(dir, config, id, { by: "product-owner", findings: "x" }, at(5)).ok).toBe(false);
  // Review reports come from reviewer roles, never the implementer.
  expect(reworkItem(dir, config, id, { by: "implementer", findings: "x" }, at(5)).ok).toBe(false);
});

test("rework re-checks the item under the lock and writes no ledger entry when refused", () => {
  const { dir, config } = project();
  const id = atVerify(dir, config);
  // Another actor moves the item back to build between the first read and the write.
  const r = reworkItem(dir, config, id, { by: "code-reviewer", findings: "late findings" }, at(4), {
    beforeWrite: () => {
      moveItem(dir, config, id, { stage: "build" }, "code-reviewer", at(4));
    },
  });
  expect(r.ok).toBe(false);
  expect(getItem(dir, id)!.rework ?? 0).toBe(0);
  expect(existsSync(mistakesPath(dir))).toBe(false);
});

test("rework counts loops from the locked item, so a concurrent loop past the limit escalates", () => {
  const { dir, config } = project();
  const id = atVerify(dir, config);
  const r = reworkItem(dir, config, id, { by: "code-reviewer", findings: "fresh findings" }, at(4), {
    beforeWrite: () => {
      updateItem(dir, id, at(4), (i) => ({ ...i, rework: 3 }));
    },
  });
  expect(r.ok).toBe(true);
  expect(getItem(dir, id)!.state).toBe("waiting_human");
  expect(getItem(dir, id)!.stage).toBe("verify");
});

test("sdlc.max_rework is a documented setting", () => {
  expect((DEFAULTS.sdlc as Table).max_rework).toBe(3);
  expect(DESCRIPTIONS["sdlc.max_rework"]).toBeTruthy();
});

// ---- Step 5: escalation up reports_to ---------------------------------------

test("a disagreement escalates to the common manager, then to the human", () => {
  const { dir, config } = project();
  const first = sendMessage(dir, config, { from: "implementer", to: "qa-engineer", type: "escalation", body: "the test plan asks for the wrong behaviour" }, { now: T0 });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(first.message.to).toBe("tech-lead");
  const second = sendMessage(dir, config, { from: "qa-engineer", to: "implementer", type: "escalation", thread: first.message.thread, body: "still disagree" }, { now: at(1) });
  expect(second.ok).toBe(true);
  if (second.ok) expect(second.message.to).toBe("human");
});

test("roles in different branches meet at their lowest common manager", () => {
  const { dir, config } = project();
  const r = sendMessage(dir, config, { from: "ui-verifier", to: "release-manager", type: "escalation", body: "release notes miss the a11y regression" }, { now: T0 });
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.message.to).toBe("product-owner");
});

// ---- Step 7: saw org standup ---------------------------------------------------

test("standup digest from a fixture board: done, in progress, blocked, waiting on human", () => {
  const { dir, config } = project();
  const a = addItem(dir, config, { title: "done one", process: "sdlc", tier: "trivial" }, T0);
  const b = addItem(dir, config, { title: "blocked one", process: "sdlc", tier: "trivial" }, T0);
  const c = addItem(dir, config, { title: "waiting one", process: "sdlc", tier: "trivial" }, T0);
  const d = addItem(dir, config, { title: "busy one", process: "sdlc", tier: "trivial" }, T0);
  addEvidence(dir, a.id, "test", "pass", at(1));
  moveItem(dir, config, a.id, { stage: "verify" }, "implementer", at(1));
  moveItem(dir, config, a.id, { stage: "release" }, "code-reviewer", at(1));
  addEvidence(dir, a.id, "human", "pass", at(1), "human");
  expect(moveItem(dir, config, a.id, { state: "done" }, "tech-lead", at(1)).ok).toBe(true);
  moveItem(dir, config, b.id, { state: "blocked" }, "human", at(1));
  moveItem(dir, config, c.id, { state: "waiting_human" }, "human", at(1));
  const { claimItem } = require("../src/board") as typeof import("../src/board");
  claimItem(dir, d.id, "implementer", 30, at(2));
  sendMessage(dir, config, { from: "tech-lead", to: "human", type: "request", body: "approve the plan?" }, { now: at(3) });
  const s = standup(dir, config, at(5));
  expect(s.blocked.map((i) => i.id)).toEqual([b.id]);
  expect(s.waiting.map((i) => i.id)).toEqual([c.id]);
  expect(s.inProgress.map((i) => i.id)).toEqual([d.id]);
  expect(s.done.map((i) => i.id)).toEqual([a.id]);
  expect(s.askedHuman).toHaveLength(1);
  const text = s.lines.join("\n");
  for (const h of ["Done", "In progress", "Blocked", "Waiting on human"]) expect(text).toContain(h);
});

test("standup leaves out items finished before the window", () => {
  const { dir, config } = project();
  const a = addItem(dir, config, { title: "old", process: "sdlc", tier: "trivial" }, T0);
  moveItem(dir, config, a.id, { state: "cancelled" }, "human", T0);
  expect(standup(dir, config, new Date(T0.getTime() + 3 * 86_400_000)).done).toEqual([]);
});

test("saw org standup is routed to the org module", () => {
  expect(isOrgCommand("org", "standup")).toBe(true);
});
