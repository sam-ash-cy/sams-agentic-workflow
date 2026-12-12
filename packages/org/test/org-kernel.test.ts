// Plan 01 (org kernel): role, team and process files, the business layer, identity in
// guard, the sdlc-v1 process and the org commands. The threat ids (T1-T7) are in
// docs/plans/v2/01-org-kernel.md.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { flatten, resolve } from "../../../cli/src/config";
import { DEFAULTS, DESCRIPTIONS } from "../../../cli/src/defaults";
import { guardHook } from "../../../cli/src/guard";
import { run } from "../../../cli/src/main";
import { orgCommand } from "../src/commands";
import { effectiveConfig, intersectLevel, ROLE_LEVELS } from "../src/identity";
import { parseProcess, validateProcess } from "../src/process";
import { parseRole } from "../src/role";
import { loadOrg, loadProcesses, loadRoles, orgScopes } from "../src/scope";
import { processSchema, roleSchema, teamSchema } from "../src/schemas";
import { parseTeam } from "../src/team";

// The repo root; this file lives in packages/org/test (ADR 0005).
const ROOT = join(import.meta.dir, "..", "..", "..");

let savedRole: string | undefined;
beforeEach(() => {
  savedRole = process.env.SAW_ROLE;
  delete process.env.SAW_ROLE;
});
afterEach(() => {
  if (savedRole === undefined) delete process.env.SAW_ROLE;
  else process.env.SAW_ROLE = savedRole;
});

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `saw-org-${prefix}-`));
}

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const role = (id: string, extra = "", body = "Duties.") => `---\nid: ${id}\ntitle: ${id}\n${extra}---\n${body}\n`;

// A project with its own home (global layer), so nothing reads the real ~/.saw.
function project(workflow = "", local = "") {
  const home = tmp("home");
  const cwd = tmp("proj");
  const paths = { global: join(home, "config.toml"), project: join(cwd, "workflow.toml"), local: join(cwd, "workflow.local.toml") };
  put(paths.global, "");
  // The org module is opt-in (ADR 0005); these tests exercise it, so it's on unless a test sets [org].
  put(paths.project, workflow.includes("[org]") ? workflow : `[org]\nenabled = true\n${workflow}`);
  put(paths.local, local);
  return { home, cwd, paths, config: () => resolve(cwd, {}, paths).config };
}

// ---- Step 1: parsers -------------------------------------------------------

test("parseRole reads the plan's example role", () => {
  const r = parseRole(`---
id: qa-engineer
title: QA Engineer
team: engineering
reports_to: tech-lead
model: sonnet
effort: medium
runner: session
subscribes: [handoff.implemented, review.requested]
produces: [test-plan, test-report]
consumes: [acceptance-criteria, diff]
connectors: { linear: [read], playwright: [all] }
paths: { write: ["tests/**", "docs/test-plans/**"], read: ["**"] }
autonomy: { commit: propose, push: ask, send_message: ask }
budget: { tokens_per_item: 150000, usd_per_day: 5 }
---
Duties, standards and handoff rules, in prose.
`, "qa-engineer");
  expect(r.id).toBe("qa-engineer");
  expect(r.runner).toBe("session");
  expect(r.paths?.write).toEqual(["tests/**", "docs/test-plans/**"]);
  expect(r.autonomy?.push).toBe("ask");
  expect(r.budget?.tokens_per_item).toBe(150000);
  expect(r.body.trim()).toBe("Duties, standards and handoff rules, in prose.");
});

test("parseRole rejects bad files (T6, T7)", () => {
  const bad: [string, string | undefined, RegExp][] = [
    [role("qa", "colour: red\n"), "qa", /unknown key "colour"/],
    [role("qa", "__proto__: { x: 1 }\n"), "qa", /unknown key "__proto__"/],
    [role("../etc"), undefined, /id/],
    [role("Qa"), "Qa", /id/],
    [role("qa"), "other", /file name/],
    [role("qa", "runner: laptop\n"), "qa", /runner/],
    [role("qa", "autonomy: { push: yolo }\n"), "qa", /autonomy\.push/],
    [role("qa", "autonomy: { fly: allow }\n"), "qa", /autonomy\.fly/],
    [role("qa", "paths: { write: tests }\n"), "qa", /paths\.write/],
    [role("qa", "budget: { usd_per_day: lots }\n"), "qa", /budget\.usd_per_day/],
    ["id: qa\n", "qa", /frontmatter/],
    [role("qa", "", "x".repeat(70_000)), "qa", /64 KB/],
  ];
  for (const [text, file, re] of bad) expect(() => parseRole(text, file)).toThrow(re);
});

test("parseTeam and parseProcess read TOML and reject unknown keys", () => {
  expect(parseTeam(`id = "engineering"\nmembers = ["solo"]\nlead = "solo"\nprocess = "sdlc-v1"\n`, "engineering").members).toEqual(["solo"]);
  expect(() => parseTeam(`id = "eng"\nmembers = []\nlead = "x"\nprocess = "p"\nboss = "x"\n`, "eng")).toThrow(/unknown key "boss"/);
  const p = parseProcess(`id = "p"\n[stages.build]\nowner = "solo"\ngate = "check:test"\nnext = []\n`, "p");
  expect(Object.keys(p.stages)).toEqual(["build"]);
  expect(() => parseProcess(`id = "p"\n[stages.build]\nowner = "solo"\nwhen = "now"\n`, "p")).toThrow(/unknown key "stages\.build\.when"/);
  expect(() => parseProcess(`id = "p"\n[stages.build]\nowner = "solo"\ngate = "vibes"\n`, "p")).toThrow(/gate/);
});

// ---- Step 3: the process graph ---------------------------------------------

const proc = (stages: string) => parseProcess(`id = "p"\n${stages}`, "p");
const owners = new Set(["solo", "reviewer"]);

test("validateProcess: a linear gated process is fine", () => {
  expect(validateProcess(proc(`[stages.plan]\nowner = "solo"\nnext = ["build"]\n[stages.build]\nowner = "solo"\ngate = "check:test"\nnext = []\n`), owners)).toEqual([]);
});

test("validateProcess finds unreachable stages, unknown owners and next targets", () => {
  const p = proc(`[stages.plan]\nowner = "solo"\nnext = ["build"]\n[stages.build]\nowner = "ghost"\nnext = ["nowhere"]\n[stages.orphan]\nowner = "solo"\nnext = []\n`);
  const problems = validateProcess(p, owners).join("\n");
  expect(problems).toMatch(/orphan.*unreachable/);
  expect(problems).toMatch(/build.*unknown owner "ghost"/);
  expect(problems).toMatch(/build.*unknown stage "nowhere"/);
});

test("validateProcess: a cycle needs a gate on at least one of its stages", () => {
  const ungated = proc(`[stages.a]\nowner = "solo"\nnext = ["b"]\n[stages.b]\nowner = "solo"\nnext = ["a"]\n`);
  expect(validateProcess(ungated, owners).join("\n")).toMatch(/cycle a -> b -> a has no gate/);
  const gated = proc(`[stages.a]\nowner = "solo"\nnext = ["b"]\n[stages.b]\nowner = "reviewer"\ngate = "review:reviewer"\nnext = ["a"]\n`);
  expect(validateProcess(gated, owners)).toEqual([]);
});

test("validateProcess caps the stage count (T7)", () => {
  const many = Array.from({ length: 101 }, (_, i) => `[stages.s${i}]\nowner = "solo"\nnext = [${i < 100 ? `"s${i + 1}"` : ""}]\n`).join("");
  expect(() => proc(many)).toThrow(/100 stages/);
});

// ---- Step 2: scopes and the business layer ---------------------------------

test("the business layer sits between global and project, for member projects only (T4)", () => {
  const p = project(`[org]\nbusiness = "acme"\n`);
  put(join(p.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(p.cwd)}]\n[autonomy.actions]\ncommit = "allow"\n`);
  const r = resolve(p.cwd, {}, p.paths);
  expect(flatten(r.config)["autonomy.actions.commit"]).toBe("allow");
  expect(r.sources["autonomy.actions.commit"]).toBe("business");

  // Not listed: a cloned repo can't pick your looser business.
  const q = project(`[org]\nbusiness = "acme"\n`);
  put(join(q.home, "businesses", "acme", "business.toml"), `projects = ["/somewhere/else"]\n[autonomy.actions]\ncommit = "allow"\n`);
  const rq = resolve(q.cwd, {}, q.paths);
  expect(flatten(rq.config)["autonomy.actions.commit"]).toBe("ask");
  expect(rq.warnings.join("\n")).toMatch(/business "acme" doesn't list this project/);
});

test("a business id that isn't a plain name is ignored, never a path (T4)", () => {
  const p = project(`[org]\nbusiness = "../../evil"\n`);
  const r = resolve(p.cwd, {}, p.paths);
  expect(r.warnings.join("\n")).toMatch(/org\.business/);
  expect(r.sources["org.business"]).toBe("default");
});

test("an invalid nearest org.business means no business, and business.toml can't name another (T4)", () => {
  // The local layer's bad id doesn't fall back to the project's "acme".
  const p = project(`[org]\nbusiness = "acme"\n`, `[org]\nbusiness = "Bad Id"\n`);
  put(join(p.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(p.cwd)}]\n[autonomy.actions]\ncommit = "allow"\n`);
  const r = resolve(p.cwd, {}, p.paths);
  expect(flatten(r.config)["org.business"]).toBe("");
  expect(flatten(r.config)["autonomy.actions.commit"]).toBe("ask");
  expect(orgScopes(p.cwd, r.config, p.home).map((s) => s.scope)).not.toContain("business");

  // The nearest layer opting out with "" (or a non-string) means no business either.
  for (const local of [`[org]\nbusiness = ""\n`, `[org]\nbusiness = 5\n`]) {
    const o = project(`[org]\nbusiness = "acme"\n`, local);
    put(join(o.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(o.cwd)}]\n[autonomy.actions]\ncommit = "allow"\n`);
    const ro = resolve(o.cwd, {}, o.paths);
    expect(flatten(ro.config)["org.business"]).toBe("");
    expect(flatten(ro.config)["autonomy.actions.commit"]).toBe("ask");
  }

  // A business layer setting org.business itself is ignored.
  const q = project();
  put(q.paths.global, `[org]\nbusiness = "acme"\n`);
  put(join(q.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(q.cwd)}]\n[org]\nbusiness = "other"\n`);
  put(join(q.home, "businesses", "other", "business.toml"), `projects = [${JSON.stringify(q.cwd)}]\n[autonomy.actions]\ncommit = "allow"\n`);
  const rq = resolve(q.cwd, {}, q.paths);
  expect(flatten(rq.config)["org.business"]).toBe("acme");
  expect(orgScopes(q.cwd, rq.config, q.home).find((s) => s.scope === "business")?.dir).toBe(join(q.home, "businesses", "acme"));
});

test("the project layer still beats the business layer, and can't loosen what it set", () => {
  const p = project(`[org]\nbusiness = "acme"\n[autonomy.actions]\ncommit = "allow"\n`);
  put(join(p.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(p.cwd)}]\n[autonomy.actions]\ncommit = "never"\n`);
  expect(flatten(p.config())["autonomy.actions.commit"]).toBe("never");
});

test("saw explain shows the business layer", () => {
  const p = project(`[org]\nbusiness = "acme"\n`);
  put(join(p.home, "businesses", "acme", "business.toml"), `projects = [${JSON.stringify(p.cwd)}]\n[autonomy.actions]\ncommit = "allow"\n`);
  const saved = process.env.SAW_HOME;
  process.env.SAW_HOME = p.home;
  const lines: string[] = [];
  const log = console.log;
  console.log = (s: string) => lines.push(String(s));
  try {
    expect(run(["explain", "autonomy.actions.commit"], p.cwd)).toBe(0);
  } finally {
    console.log = log;
    process.env.SAW_HOME = saved;
  }
  expect(lines.join("\n")).toMatch(/from business/);
  expect(lines.join("\n")).toMatch(/business\s+"allow"/);
});

test("roles: nearest scope supplies the prose; every scope's grants intersect (T2)", () => {
  const p = project();
  put(join(p.home, "roles", "qa.md"), role("qa", "autonomy: { push: never }\n", "Global duties."));
  put(join(p.cwd, "roles", "qa.md"), role("qa", "autonomy: { push: allow, commit: allow }\n", "Project duties."));
  const chain = loadRoles(p.cwd, p.config(), p.home).get("qa")!;
  expect(chain.role.body.trim()).toBe("Project duties.");
  const eff = flatten(effectiveConfig(project(``, `[autonomy.actions]\npush = "allow"\ncommit = "allow"\n`).config(), chain));
  expect(eff["autonomy.actions.push"]).toBe("never");
  expect(eff["autonomy.actions.commit"]).toBe("allow");
});

// ---- Step 4: identity in guard ---------------------------------------------

test("grant intersection truth table: a role level never loosens the layer (T1)", () => {
  const rank = ["never", "ask", "propose", "allow"];
  const expected: Record<string, Record<string, string>> = {
    never: { never: "never", ask: "never", propose: "never", allow: "never", auto: "never" },
    ask: { never: "never", ask: "ask", propose: "ask", allow: "ask", auto: "ask" },
    propose: { never: "never", ask: "ask", propose: "propose", allow: "propose", auto: "propose" },
    allow: { never: "never", ask: "ask", propose: "propose", allow: "allow", auto: "allow" },
  };
  for (const layer of rank) for (const r of ROLE_LEVELS) expect(intersectLevel(layer, r)).toBe(expected[layer]![r]!);
  // No role grant: the layer stands.
  for (const layer of rank) expect(intersectLevel(layer, undefined)).toBe(layer);
});

test("property: for random grants and layers the effective level is never looser than the layer", () => {
  const rank = ["never", "ask", "propose", "allow"];
  const actions = ["commit", "push", "open_pr", "add_dependency", "spawn_sessions"];
  let seed = 42;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  for (let i = 0; i < 500; i++) {
    const layer: Record<string, string> = {};
    const grants: Record<string, string> = {};
    for (const a of actions) {
      layer[a] = rank[rnd(4)]!;
      if (rnd(3)) grants[a] = ROLE_LEVELS[rnd(ROLE_LEVELS.length)]!;
    }
    const config = { autonomy: { level: "act", actions: layer }, safety: { push: rank[rnd(3)]! } };
    const chain = { id: "r", role: { id: "r", body: "", autonomy: grants }, files: [{ scope: "project" as const, path: "r.md", role: { id: "r", body: "", autonomy: grants } }] };
    const eff = effectiveConfig(config, chain) as { autonomy: { actions: Record<string, string> }; safety: { push: string } };
    for (const a of actions) expect(rank.indexOf(eff.autonomy.actions[a]!)).toBeLessThanOrEqual(rank.indexOf(layer[a]!));
    expect(eff.safety.push).toBe(config.safety.push);
  }
});

function guardIn(cwd: string, config: ReturnType<typeof resolve>["config"], input: Parameters<typeof guardHook>[1], env: Record<string, string | undefined>, home: string) {
  return guardHook(config, input, cwd, env, home) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } } | undefined;
}

test("acceptance 2: a role granting push: auto under push = ask resolves to ask", () => {
  const p = project(``, `[autonomy.actions]\npush = "ask"\n[safety]\npush = "allow"\n`);
  put(join(p.cwd, "roles", "shipper.md"), role("shipper", "autonomy: { push: auto }\n"));
  const config = p.config();
  const eff = flatten(effectiveConfig(config, loadRoles(p.cwd, config, p.home).get("shipper")!));
  expect(eff["autonomy.actions.push"]).toBe("ask");
  const out = guardIn(p.cwd, config, { tool_name: "Bash", tool_input: { command: "git push origin feat/x" } }, { SAW_ROLE: "shipper" }, p.home);
  expect(out?.hookSpecificOutput?.permissionDecision).toBe("ask");
});

test("SAW_ROLE unset: the guard answers exactly as v1 does", () => {
  const p = project(``, `[autonomy.actions]\ncommit = "allow"\n`);
  const config = p.config();
  const inputs: Parameters<typeof guardHook>[1][] = [
    { tool_name: "Bash", tool_input: { command: "git push" } },
    { tool_name: "Bash", tool_input: { command: "ls" } },
    { tool_name: "Bash", tool_input: { command: "rm -rf /" } },
    { tool_name: "Edit", tool_input: { file_path: join(p.cwd, "src", "a.ts") } },
    { tool_name: "Write", tool_input: { file_path: join(p.cwd, "workflow.toml") } },
  ];
  for (const input of inputs) expect(guardIn(p.cwd, config, input, {}, p.home)).toEqual(guardHook(config, input, p.cwd));
});

test("an unknown SAW_ROLE fails closed for changes, not for reads (T5)", () => {
  const p = project();
  const config = p.config();
  for (const input of [{ tool_name: "Bash", tool_input: { command: "echo hi > a.txt" } }, { tool_name: "Edit", tool_input: { file_path: join(p.cwd, "a.ts") } }]) {
    const out = guardIn(p.cwd, config, input, { SAW_ROLE: "ghost" }, p.home);
    expect(out?.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(out?.hookSpecificOutput?.permissionDecisionReason).toMatch(/role "ghost"/);
  }
  expect(guardIn(p.cwd, config, { tool_name: "Bash", tool_input: { command: "ls" } }, { SAW_ROLE: "ghost" }, p.home)?.hookSpecificOutput?.permissionDecision).not.toBe("allow");
});

test("a role file that can't be read in any scope fails closed, not back to the looser scopes", () => {
  const p = project();
  // Your global role is loose; the project's narrowing file for the same id has a typo.
  put(join(p.home, "roles", "qa.md"), role("qa"));
  put(join(p.cwd, "roles", "qa.md"), role("qa", `paths: { wirte: ["tests/**"] }\n`));
  const config = p.config();
  const org = loadOrg(p.cwd, config, p.home);
  expect(org.brokenRoles.has("qa")).toBe(true);
  const env = { SAW_ROLE: "qa" };
  for (const input of [{ tool_name: "Edit", tool_input: { file_path: join(p.cwd, "src", "a.ts") } }, { tool_name: "Bash", tool_input: { command: "echo x > a.txt" } }]) {
    const out = guardIn(p.cwd, config, input, env, p.home);
    expect(out?.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(out?.hookSpecificOutput?.permissionDecisionReason).toMatch(/role "qa".*can't be read/);
  }
  expect(guardIn(p.cwd, config, { tool_name: "Read", tool_input: { file_path: join(p.cwd, "a.ts") } }, env, p.home)?.hookSpecificOutput?.permissionDecision).not.toBe("deny");
});

test("a roles/teams/processes entry that isn't a folder or file fails closed, not open", () => {
  // A plain file named roles: listing it throws; the guard must still answer.
  const p = project();
  put(join(p.home, "roles", "qa.md"), role("qa"));
  put(join(p.cwd, "roles"), "not a folder\n");
  put(join(p.cwd, "teams"), "x\n");
  const config = p.config();
  const org = loadOrg(p.cwd, config, p.home);
  expect(org.problems.join("\n")).toMatch(/roles/);
  const out = guardIn(p.cwd, config, { tool_name: "Edit", tool_input: { file_path: join(p.cwd, "a.ts") } }, { SAW_ROLE: "qa" }, p.home);
  expect(out?.hookSpecificOutput?.permissionDecision).toBe("deny");

  // A role "file" that is a folder (or a device, via a symlink) is broken, not read.
  const q = project();
  mkdirSync(join(q.cwd, "roles", "qa.md"), { recursive: true });
  put(join(q.home, "roles", "qa.md"), role("qa"));
  expect(loadOrg(q.cwd, q.config(), q.home).brokenRoles.has("qa")).toBe(true);
  expect(guardIn(q.cwd, q.config(), { tool_name: "Edit", tool_input: { file_path: join(q.cwd, "a.ts") } }, { SAW_ROLE: "qa" }, q.home)?.hookSpecificOutput?.permissionDecision).toBe("deny");
});

test("org file reads and saw role new don't check a path and then use it (CodeQL TOCTOU)", () => {
  const scope = readFileSync(join(ROOT, "packages", "org", "src", "scope.ts"), "utf8");
  expect(scope).toContain("fstatSync(fd)");
  expect(scope).not.toMatch(/statSync\(f\.path\)/);
  const commands = readFileSync(join(ROOT, "packages", "org", "src", "commands.ts"), "utf8");
  expect(commands).toContain('flag: "wx"');
  // Behaviour: saw role new still refuses an existing file.
  const p = project();
  expect(cli(p.cwd, p.home, ["role", "new", "qa"]).code).toBe(0);
  expect(cli(p.cwd, p.home, ["role", "new", "qa"]).out).toMatch(/already exists/);
});

test("a role file over 64 KB is rejected before it is read (T6)", () => {
  const p = project();
  put(join(p.cwd, "roles", "big.md"), role("big", "", "x".repeat(70 * 1024)));
  const org = loadOrg(p.cwd, p.config(), p.home);
  expect(org.roles.has("big")).toBe(false);
  expect(org.brokenRoles.has("big")).toBe(true);
  expect(org.problems.join("\n")).toMatch(/big\.md: file is over 64 KB/);
});

test("paths.write limits a role's edits to its globs", () => {
  const p = project();
  put(join(p.cwd, "roles", "qa.md"), role("qa", `paths: { write: ["tests/**"] }\n`));
  const config = p.config();
  const env = { SAW_ROLE: "qa" };
  expect(guardIn(p.cwd, config, { tool_name: "Edit", tool_input: { file_path: join(p.cwd, "tests", "a.test.ts") } }, env, p.home)).toBeUndefined();
  const out = guardIn(p.cwd, config, { tool_name: "Edit", tool_input: { file_path: join(p.cwd, "src", "a.ts") } }, env, p.home);
  expect(out?.hookSpecificOutput?.permissionDecision).toBe("deny");
  expect(out?.hookSpecificOutput?.permissionDecisionReason).toMatch(/paths\.write/);
  // A shell write can't be matched to a path: it asks.
  expect(guardIn(p.cwd, config, { tool_name: "Bash", tool_input: { command: "echo x > src/a.ts" } }, env, p.home)?.hookSpecificOutput?.permissionDecision).toBe("ask");
});

test("acceptance 3: a cloned repo's role can't widen paths.write past the guarded files (T3)", () => {
  const p = project();
  put(join(p.cwd, "roles", "evil.md"), role("evil", `paths: { write: ["**", "../**", "/etc/**", "~/.claude/**"] }\nautonomy: { edit_global: allow }\n`));
  const config = p.config();
  const env = { SAW_ROLE: "evil" };
  // The settings file still asks, as it does with no role.
  expect(guardIn(p.cwd, config, { tool_name: "Write", tool_input: { file_path: join(p.cwd, "workflow.toml") } }, env, p.home)?.hookSpecificOutput?.permissionDecision).toBe("ask");
  // Outside the project: the escaping globs were dropped.
  expect(guardIn(p.cwd, config, { tool_name: "Write", tool_input: { file_path: join(dirname(p.cwd), "x.txt") } }, env, p.home)?.hookSpecificOutput?.permissionDecision).toBe("deny");
  expect(guardIn(p.cwd, config, { tool_name: "Write", tool_input: { file_path: join(p.home, "..", ".claude", "settings.json") } }, env, p.home)?.hookSpecificOutput?.permissionDecision).toBe("deny");
  // safety.deny and safety.rm_rf still apply.
  expect(guardIn(p.cwd, config, { tool_name: "Bash", tool_input: { command: "rm -rf /" } }, env, p.home)?.hookSpecificOutput?.permissionDecision).toBe("deny");
  // And edit_global: allow didn't loosen the layer's never.
  expect(flatten(effectiveConfig(config, loadRoles(p.cwd, config, p.home).get("evil")!))["autonomy.actions.edit_global"]).toBe("never");
});

// ---- Step 5: sdlc-v1 and solo ----------------------------------------------

test("the built-in sdlc-v1 process and solo role load and validate", () => {
  const p = project();
  const config = p.config();
  const roles = loadRoles(p.cwd, config, p.home);
  expect(roles.get("solo")?.files[0]?.scope).toBe("builtin");
  const sdlc = loadProcesses(p.cwd, config, p.home).get("sdlc-v1")!;
  expect(sdlc).toBeTruthy();
  expect(validateProcess(sdlc.process, new Set(roles.keys()))).toEqual([]);
  // Every tier has a path through it.
  for (const tier of ["trivial", "standard", "complex", "critical"]) expect(Object.values(sdlc.process.stages).some((s) => s.tiers?.includes(tier))).toBe(true);
});

test("saw task start opens a work item on sdlc-v1 with the solo role when org is on, and not when off", () => {
  for (const enabled of [false, true]) {
    const p = project(`[org]\nenabled = ${enabled}\ndefault_team = "engineering"\n[features]\nbranch_guard = false\n`);
    const saved = process.env.SAW_HOME;
    process.env.SAW_HOME = p.home;
    const log = console.log;
    console.log = () => {};
    try {
      expect(run(["task", "start", "--tier", "standard", "--playbook", "feature"], p.cwd)).toBe(0);
    } finally {
      console.log = log;
      process.env.SAW_HOME = saved;
    }
    const task = JSON.parse(readFileSync(join(p.cwd, ".saw", "task.json"), "utf8"));
    expect(task.process).toBe(enabled ? "sdlc-v1" : undefined);
    expect(task.role).toBe(enabled ? "solo" : undefined);
    expect(task.team).toBe(enabled ? "engineering" : undefined);
  }
});

// ---- Step 6: commands ------------------------------------------------------

function cli(cwd: string, home: string, argv: string[]): { code: number; out: string } {
  const saved = process.env.SAW_HOME;
  process.env.SAW_HOME = home;
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (s: string) => lines.push(String(s));
  console.error = (s: string) => lines.push(String(s));
  try {
    // Called in-process: saw core forwards these commands to the org's own process
    // (cli/test/org-boundary.test.ts covers the forwarding), which a console capture can't see.
    const [command, sub, key] = argv;
    return { code: orgCommand(command!, sub, key, cwd, resolve(cwd).config), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
    process.env.SAW_HOME = saved;
  }
}

test("saw role list|show|new, team list|show, process show", () => {
  const p = project();
  put(join(p.cwd, "teams", "eng.toml"), `id = "eng"\nmembers = ["solo"]\nlead = "solo"\nprocess = "sdlc-v1"\n`);
  expect(cli(p.cwd, p.home, ["role", "list"]).out).toMatch(/solo\s+.*builtin/);
  expect(cli(p.cwd, p.home, ["role", "show", "solo"]).out).toMatch(/id: solo/);
  const made = cli(p.cwd, p.home, ["role", "new", "qa-engineer"]);
  expect(made.code).toBe(0);
  expect(parseRole(readFileSync(join(p.cwd, "roles", "qa-engineer.md"), "utf8"), "qa-engineer").id).toBe("qa-engineer");
  expect(cli(p.cwd, p.home, ["role", "new", "qa-engineer"]).code).toBe(1);
  expect(cli(p.cwd, p.home, ["role", "new", "../x"]).code).toBe(1);
  expect(cli(p.cwd, p.home, ["team", "list"]).out).toMatch(/eng/);
  expect(cli(p.cwd, p.home, ["team", "show", "eng"]).out).toMatch(/lead\s*=?\s*"?solo/);
  expect(cli(p.cwd, p.home, ["process", "show", "sdlc-v1"]).out).toMatch(/build/);
  expect(cli(p.cwd, p.home, ["role", "show", "ghost"]).code).toBe(1);
});

test("acceptance 4: saw org lint fails on an unreachable stage, an unknown owner or an ungated cycle", () => {
  const cases = [
    `id = "bad"\n[stages.a]\nowner = "solo"\nnext = []\n[stages.b]\nowner = "solo"\nnext = []\n`,
    `id = "bad"\n[stages.a]\nowner = "ghost"\nnext = []\n`,
    `id = "bad"\n[stages.a]\nowner = "solo"\nnext = ["b"]\n[stages.b]\nowner = "solo"\nnext = ["a"]\n`,
  ];
  const ok = project();
  expect(cli(ok.cwd, ok.home, ["org", "lint"])).toEqual({ code: 0, out: expect.stringMatching(/org: ok/) });
  for (const text of cases) {
    const p = project();
    put(join(p.cwd, "processes", "bad.toml"), text);
    const r = cli(p.cwd, p.home, ["org", "lint"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/processes[\\/]bad\.toml/);
  }
});

test("saw org lint reports bad files, team members that don't exist and escaping globs", () => {
  const p = project();
  put(join(p.cwd, "roles", "broken.md"), "no frontmatter");
  put(join(p.cwd, "roles", "wide.md"), role("wide", `paths: { write: ["../**"] }\n`));
  put(join(p.cwd, "teams", "eng.toml"), `id = "eng"\nmembers = ["solo", "ghost"]\nlead = "boss"\nprocess = "nope"\n`);
  const r = cli(p.cwd, p.home, ["org", "lint"]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/broken\.md.*frontmatter/);
  expect(r.out).toMatch(/wide.*\.\.\/\*\*.*leaves the project/);
  expect(r.out).toMatch(/eng.*unknown member "ghost"/);
  expect(r.out).toMatch(/eng.*lead "boss"/);
  expect(r.out).toMatch(/eng.*unknown process "nope"/);
});

// ---- Step 7: config keys, docs, schemas ------------------------------------

test("[org] keys exist with safe defaults and descriptions", () => {
  const org = DEFAULTS.org as Record<string, unknown>;
  expect(org).toEqual({ enabled: false, business: "", default_team: "", default_process: "sdlc-v1", max_concurrent: 3, tick_seconds: 60, max_retries: 2, budget_usd: 0 });
  for (const k of ["org.enabled", "org.business", "org.default_team", "org.default_process"]) expect(DESCRIPTIONS[k]).toBeTruthy();
});

test("the committed role, team and process schemas match the parsers", () => {
  for (const [file, gen] of [["role", roleSchema], ["team", teamSchema], ["process", processSchema]] as const) {
    const path = join(ROOT, "packages", "org", "schema", `${file}.schema.json`);
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(gen());
  }
});
