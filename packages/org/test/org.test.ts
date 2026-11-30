// Plan 03 steps 2-7 and the acceptance criteria, with the fake runner: a three-stage
// process to done, budget caps, stop, crash/retry/escalation, the assignment snapshot,
// the subagent and worktree runners, role identity, and the saw org CLI.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Table } from "../../../cli/src/defaults";
import { run } from "../../../cli/src/main";
import { addItem, getItem, listItems, moveItem } from "../../../cli/src/org/board";
import { readThread } from "../../../cli/src/org/bus";
import { listThreads } from "../../../cli/src/org/transport-fs";
import { buildAssignment, renderAssignment, runnerEnv } from "../src/assignment";
import { recordRun, spendToday } from "../src/budget";
import { orgDispatch } from "../src/cli";
import { identity } from "../src/core";
import { readDispatch, statusLines, stop, tick } from "../src/org";
import { fakeRunner, type Runner } from "../src/runner";
import { pendingSubagents, subagentRunner, subagentStopped } from "../src/runner-subagent";
import { prepareWorktree, worktreeBranch } from "../src/runner-worktree";

const T0 = new Date("2026-11-30T10:00:00.000Z");
const ENV_KEYS = ["SAW_ROLE", "SAW_ITEM", "SAW_ORIGIN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] as const;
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

const role = (id: string, extra = ""): string => `---\nid: ${id}\nrunner: subagent\n${extra}---\n\nThe ${id} role. Do the ${id} work.\n`;

function project(roleExtra: Record<string, string> = {}): { dir: string; config: Table } {
  const dir = mkdtempSync(join(tmpdir(), "saw-org-"));
  writeFileSync(join(dir, "workflow.toml"), "");
  mkdirSync(join(dir, "roles"), { recursive: true });
  for (const r of ["lead", "dev", "qa-engineer"]) writeFileSync(join(dir, "roles", `${r}.md`), role(r, roleExtra[r] ?? ""));
  mkdirSync(join(dir, "processes"), { recursive: true });
  writeFileSync(join(dir, "processes", "three.toml"), `id = "three"
[stages.plan]
owner = "lead"
gate = "none"
next = ["build"]
[stages.build]
owner = "dev"
gate = "none"
next = ["verify"]
[stages.verify]
owner = "qa-engineer"
gate = "none"
next = []
`);
  return { dir, config: { ...DEFAULTS, org: { ...(DEFAULTS.org as Table), max_retries: 2 } } };
}

const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);
let ids = 0;
const deps = (runner: Runner, now = (): Date => T0) => ({ runners: new Map([["subagent", runner]]), now, newId: () => `run_${++ids}` });

// The fake agent does its stage: moves the item on, or finishes it at the last stage.
const worker = (dir: string, config: Table) => fakeRunner((a) => {
  const next = a.next[0];
  const r = moveItem(dir, config, a.item.id, next ? { stage: next } : { state: "done" }, a.role, T0);
  if (!r.ok) throw new Error(r.reason);
}, "subagent");

test("acceptance 1: with a fake runner, a three-stage process moves one item to done in three ticks", async () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "ship it", process: "three" }, T0);
  const r = worker(dir, config);
  for (let i = 0; i < 3; i++) await tick(dir, config, deps(r));
  expect(getItem(dir, item.id)?.state).toBe("done");
  expect(r.started.map((a) => a.role)).toEqual(["lead", "dev", "qa-engineer"]);
  // The fourth tick collects the last run; nothing is left running.
  await tick(dir, config, deps(r));
  expect(readDispatch(dir).handles).toEqual([]);
});

test("acceptance 2: a role at its budget cap is skipped and status shows blocked: budget", async () => {
  const { dir, config } = project({ lead: "budget:\n  usd_per_day: 2\n" });
  const item = addItem(dir, config, { title: "x", process: "three" }, T0);
  recordRun(dir, { at: T0.toISOString(), role: "lead", runner: "subagent", usd: 2, tokens: 0, exit: "done" });
  expect(spendToday(dir, T0).roles.lead).toBe(2);
  const r = worker(dir, config);
  const res = await tick(dir, config, deps(r));
  expect(res.started).toEqual([]);
  expect(getItem(dir, item.id)?.state).toBe("ready");
  expect(statusLines(dir, T0).some((l) => l.includes(item.id) && l.includes("blocked: budget"))).toBe(true);
  // A new day: the cap resets.
  expect((await tick(dir, config, deps(r, () => new Date("2026-12-01T10:00:00.000Z")))).started.length).toBe(1);
});

test("acceptance 3: saw org stop leaves no claimed item without a live handle", async () => {
  const { dir, config } = project();
  const a = addItem(dir, config, { title: "a", process: "three" }, T0);
  // An agent that never finishes on its own.
  const slow: Runner = { ...fakeRunner(() => {}, "subagent"), status: async () => "running" };
  const s = fakeRunner(() => {}, "subagent");
  const runner: Runner = { ...s, status: async (h) => (s.stopped.includes(h.id) ? "done" : "running") };
  await tick(dir, config, deps(runner));
  expect(getItem(dir, a.id, T0)?.state).toBe("claimed");
  expect(await stop(dir, config, deps(runner))).toBe(1);
  const st = readDispatch(dir);
  expect(st.handles).toEqual([]);
  expect(st.stopping).toBe(true);
  // Even after the lease would have expired, nothing is claimed; and a stopped org starts nothing.
  expect(listItems(dir, at(120)).filter((i) => i.state === "claimed")).toEqual([]);
  expect((await tick(dir, config, deps(slow))).started).toEqual([]);
});

test("acceptance 4: a runner crash releases the item and posts an escalation after org.max_retries", async () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "three" }, T0);
  const crash = fakeRunner(() => ({ state: "crashed" }), "subagent");
  await tick(dir, config, deps(crash)); // start 1
  const t2 = await tick(dir, config, deps(crash)); // collect crash 1 (released), start 2
  expect(t2.finished[0]?.exit).toBe("crashed");
  expect(t2.started.length).toBe(1);
  const t3 = await tick(dir, config, deps(crash)); // collect crash 2: blocked and escalated
  expect(t3.escalated).toEqual([item.id]);
  expect(getItem(dir, item.id)?.state).toBe("blocked");
  const escalations = listThreads(dir).flatMap((t) => readThread(dir, t).messages).filter((m) => m.type === "escalation" && m.item === item.id);
  expect(escalations.length).toBe(1);
  expect(t3.started).toEqual([]);
});

test("acceptance 5: an agent run as qa-engineer is denied a write outside its paths.write", () => {
  const { dir, config } = project({ "qa-engineer": "paths:\n  write: [\"tests/**\"]\n" });
  const item = addItem(dir, config, { title: "x", process: "three" }, T0);
  const env = runnerEnv({ role: "qa-engineer", item });
  expect(env).toEqual({ SAW_ROLE: "qa-engineer", SAW_ITEM: item.id });
  const out = identity(config, { tool_name: "Write", tool_input: { file_path: join(dir, "src", "app.ts") } }, dir, env, dir);
  expect(out.verdict?.decision).toBe("deny");
  const ok = identity(config, { tool_name: "Write", tool_input: { file_path: join(dir, "tests", "a.test.ts") } }, dir, env, dir);
  expect(ok.verdict).toBeUndefined();
});

test("the assignment carries the role, item, messages, stage and how to finish (snapshot)", () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "fixed", process: "three", accept: ["it works"] }, T0);
  const a = buildAssignment(dir, config, { ...item, id: "itm_000001" }, "lead", 1.5);
  const text = renderAssignment(a);
  expect(text).toContain("You are the **lead** role, working item **itm_000001** (\"fixed\") at stage **plan** of process three.");
  expect(text).toContain("The lead role. Do the lead work.");
  expect(text).toContain("- Budget left: $1.50");
  expect(text).toContain("next: build");
  expect(text).toContain("SAW_ROLE=lead, SAW_ITEM=itm_000001");
  expect(text).not.toMatch(/\{\{\w+\}\}/);
  // A value holding a placeholder isn't expanded again.
  expect(renderAssignment({ ...a, item: { ...a.item, title: "{{role}}" } })).toContain("(\"{{role}}\")");
});

test("subagent runner: queues a request, and SubagentStop ends it", async () => {
  const { dir, config } = project();
  const item = addItem(dir, config, { title: "x", process: "three" }, T0);
  const r = subagentRunner(dir, true);
  const res = await tick(dir, config, deps(r));
  expect(res.started.length).toBe(1);
  expect(pendingSubagents(dir).map((p) => p.item)).toEqual([item.id]);
  expect(await r.status(res.started[0]!)).toBe("running");
  expect(subagentStopped(dir, res.started[0]!.id, true, 0.25)).toBe(true);
  const t2 = await tick(dir, config, deps(r));
  expect(t2.finished.map((f) => f.exit)).toEqual(["done"]);
  expect(spendToday(dir, T0).roles.lead).toBe(0.25);
  expect(pendingSubagents(dir).length).toBe(1); // the next pick (released item, same stage)
  expect(await subagentRunner(dir, false).available()).toBe(false);
});

test("worktree runner: the item's own worktree and branch, reused on a retry", () => {
  const calls: string[][] = [];
  const dir = mkdtempSync(join(tmpdir(), "saw-wt-"));
  const git = (args: string[]) => {
    calls.push(args);
    if (args[0] === "worktree") mkdirSync(args[args.indexOf("add") + (args.includes("-b") ? 3 : 1)]!, { recursive: true });
    return { code: args[0] === "rev-parse" ? 1 : 0, out: "" };
  };
  const path = prepareWorktree(dir, "itm_abc123", "main", git);
  expect(calls.at(-1)).toEqual(["worktree", "add", "-b", worktreeBranch("itm_abc123"), path, "main"]);
  expect(prepareWorktree(dir, "itm_abc123", "main", git)).toBe(path);
  expect(calls.length).toBe(2);
});

test("saw org status and tick through the CLI; a crashed runner start counts as a crash", async () => {
  const { dir, config } = project();
  addItem(dir, config, { title: "x", process: "three" }, T0);
  expect(run(["org", "status"], dir)).toBe(0);
  expect(run(["org", "nope"], dir)).toBe(1);
  const broken: Runner = { ...fakeRunner(() => {}, "subagent"), start: async () => { throw new Error("boom"); } };
  expect(await orgDispatch("tick", [], dir, config, deps(broken))).toBe(0);
  expect(listItems(dir, T0)[0]?.state).toBe("ready");
  expect(Object.values(readDispatch(dir).retries)).toEqual([1]);
  expect(await orgDispatch("run", ["--ticks", "0"], dir, config, deps(broken))).toBe(1);
  expect(existsSync(join(dir, ".saw", "org", "dispatch.json"))).toBe(true);
  expect(readFileSync(join(dir, ".saw", "org", "dispatch.json"), "utf8")).toContain("\"handles\"");
});
