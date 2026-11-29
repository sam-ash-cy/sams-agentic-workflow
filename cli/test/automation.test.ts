import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelFor, reviewerModels } from "../src/agents";
import { claudeArgv, itemCap, stopReasons } from "../src/autopilot";
import { AUTOMATION_PRESET, ENFORCED_MODES, flatten, resolve, taskBudget } from "../src/config";
import { DEFAULTS, DESCRIPTIONS, ENUMS } from "../src/defaults";

// setup.ts pins the built-in automation default to "assisted" so the v1 suite runs
// unchanged; these tests use the real default.
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

function layers(global = "", project = "", local = "") {
  const dir = mkdtempSync(join(tmpdir(), "saw-automation-"));
  const paths = { global: join(dir, "global.toml"), project: join(dir, "workflow.toml"), local: join(dir, "workflow.local.toml") };
  writeFileSync(paths.global, global);
  writeFileSync(paths.project, project);
  writeFileSync(paths.local, local);
  return resolve(dir, {}, paths);
}

test("automation is a key with auto | assisted | manual, default auto, described", () => {
  expect(DEFAULTS.automation).toBe("auto");
  expect(ENUMS.automation).toEqual(["auto", "assisted", "manual"]);
  expect(DESCRIPTIONS.automation).toBeTruthy();
});

test("auto turns the hard modes, task opening and parallel sessions on, and says the preset set them", () => {
  const r = layers();
  const flat = flatten(r.config);
  for (const key of ENFORCED_MODES) expect(flat[key]).toBe("hard");
  expect(flat["routing.auto"]).toBe("start");
  expect(flat["features.parallel_sessions"]).toBe(true);
  expect(r.sources["verify.mode"]).toBe("automation=auto");
});

test("assisted keeps the v1 defaults", () => {
  const r = layers('automation = "assisted"');
  const flat = flatten(r.config);
  for (const key of Object.keys(AUTOMATION_PRESET)) {
    if (key === "features.trail") continue;
    expect(flat[key]).toEqual(flatten(DEFAULTS)[key]!);
  }
  expect(flat["verify.mode"]).toBe("soft");
  expect(flat["features.parallel_sessions"]).toBe(false);
});

test("manual turns the automation off", () => {
  const flat = flatten(layers("", "", 'automation = "manual"').config);
  expect(flat["routing.auto"]).toBe("off");
  expect(flat["verify.mode"]).toBe("soft");
});

test("a key set in a layer beats the preset from the same or an earlier layer", () => {
  const flat = flatten(layers('automation = "auto"\n[style]\nmode = "soft"').config);
  expect(flat["style.mode"]).toBe("soft");
  expect(flat["verify.mode"]).toBe("hard");
});

test("a committed workflow.toml can't use the preset to loosen guardrails", () => {
  // Your global layer is auto; the cloned repo asks for assisted (looser verify.mode).
  const r = layers("", 'automation = "assisted"');
  const flat = flatten(r.config);
  expect(flat["verify.mode"]).toBe("hard");
  expect(r.warnings.join("\n")).toContain("automation");
  // Non-guardrail keys still follow it.
  expect(flat["style.mode"]).toBe("soft");
});

test("SAW_AUTOMATION changes only the built-in default", () => {
  process.env.SAW_AUTOMATION = "assisted";
  expect(flatten(layers().config)["verify.mode"]).toBe("soft");
  expect(flatten(layers('automation = "auto"').config)["verify.mode"]).toBe("hard");
});

test("budgets: a USD cap per tier, a daily cap and a turn cap, all described", () => {
  const flat = flatten(DEFAULTS);
  for (const tier of ["trivial", "standard", "complex", "critical"]) {
    expect(typeof flat[`budgets.task.${tier}`]).toBe("number");
    expect(DESCRIPTIONS[`budgets.task.${tier}`]).toBeTruthy();
  }
  expect(typeof flat["budgets.daily_usd"]).toBe("number");
  expect(typeof flat["budgets.max_turns"]).toBe("number");
  // 0 (no cap) is the built-in value; auto sets provisional caps.
  expect(taskBudget(layers('automation = "assisted"').config, "critical")).toEqual({ usd: 0, turns: 0 });
  expect(taskBudget(layers().config, "critical")).toEqual({ usd: 30, turns: 200 });
});

test("autopilot caps an item at its tier's budget and stops at the daily cap", () => {
  const c = layers('[autopilot]\nper_item_usd = 10\n').config;
  expect(itemCap(c, { status: "approved", slug: "a", text: "", tier: "trivial" })).toEqual({ usd: 1, turns: 200 });
  expect(itemCap(c, { status: "approved", slug: "a", text: "" })).toEqual({ usd: 5, turns: 200 });
  expect(claudeArgv("id", 1, false, "main", 200)).toContain("--max-turns");
  expect(claudeArgv("id", 1, false, "main")).not.toContain("--max-turns");
  const dir = mkdtempSync(join(tmpdir(), "saw-daily-"));
  const today = new Date().toISOString();
  require("node:fs").mkdirSync(join(dir, ".saw"));
  writeFileSync(join(dir, ".saw", "metrics.jsonl"), JSON.stringify({ kind: "autopilot", at: today, item: "x", outcome: "pr", cost_usd: 60 }) + "\n");
  const reasons = stopReasons(dir, flattenToConfig(c, { "autopilot.enabled": true }), { spent_usd: 0, failures: 0, done: {} }, []);
  expect(reasons.join("\n")).toContain("budgets.daily_usd");
});

function flattenToConfig(c: ReturnType<typeof layers>["config"], extra: Record<string, unknown>) {
  const copy = JSON.parse(JSON.stringify(c));
  for (const [k, v] of Object.entries(extra)) {
    const parts = k.split(".");
    let node = copy;
    for (const p of parts.slice(0, -1)) node = node[p];
    node[parts.at(-1)!] = v;
  }
  return copy;
}

test("auto pairs models by tier: sonnet implements and opus reviews up to standard, opus both above, plus a sonnet second opinion on critical", () => {
  const c = layers().config;
  expect(modelFor(c, "implement", "trivial")).toBe("sonnet");
  expect(modelFor(c, "implement", "standard")).toBe("sonnet");
  expect(modelFor(c, "review", "standard")).toBe("opus");
  expect(modelFor(c, "security_review", "trivial")).toBe("opus");
  expect(modelFor(c, "implement", "complex")).toBe("opus");
  expect(modelFor(c, "review", "complex")).toBe("opus");
  expect(reviewerModels(c, "critical")).toEqual({ reviewer: "opus", second_opinion: "sonnet" });
  expect(reviewerModels(c, "standard")).toEqual({ reviewer: "opus", second_opinion: undefined });
});

test("assisted keeps the v1 role models", () => {
  const c = layers('automation = "assisted"').config;
  expect(modelFor(c, "review", "standard")).toBe("sonnet");
  expect(modelFor(c, "implement", "trivial")).toBe("opus");
  expect(reviewerModels(c, "critical").second_opinion).toBeUndefined();
});

test("features.trail follows whether trail is on PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-path-"));
  const exe = process.platform === "win32" ? "trail.cmd" : "trail";
  writeFileSync(join(dir, exe), "");
  const old = process.env.PATH;
  try {
    process.env.PATH = dir;
    expect(flatten(layers().config)["features.trail"]).toBe(true);
    process.env.PATH = mkdtempSync(join(tmpdir(), "saw-nopath-"));
    expect(flatten(layers().config)["features.trail"]).toBe(false);
  } finally {
    process.env.PATH = old;
  }
});
