// Plan 15 stage 1 ("remove and fix"): the A.7 removals, saw migrate's rewrites, the Part F
// key ranking and the Part J ADR lock.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTOMATION_PRESET, DEFAULT_KEYS, ENFORCED_MODES, guarded, loosens, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { migrate } from "../src/migrate";
import { sessionHook } from "../src/sessions";
import { carryApproval, committedRepo } from "./helpers";
import { startTask } from "../src/task";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  process.env.SAW_AUTOMATION = "assisted";
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const root = join(import.meta.dir, "..", "..");

test("review_session, split, autopilot and the [sessions] gate are gone", () => {
  for (const f of ["review-session.ts", "split.ts", "autopilot.ts"]) expect(existsSync(join(root, "cli", "src", f))).toBe(false);
  for (const prefix of ["review_session.", "sessions.", "autopilot."]) expect(Object.keys(DEFAULT_KEYS).filter((k) => k.startsWith(prefix))).toEqual([]);
  expect(ENFORCED_MODES).not.toContain("sessions.mode");
  const cwd = mkdtempSync(join(tmpdir(), "saw-gone-"));
  for (const cmd of [["review-session", "run"], ["split", "x"], ["autopilot"]]) expect(run(cmd, cwd)).not.toBe(0);
  // No PR hold, no session-per-unit gate.
  const config = { sessions: { new_per: ["feature"], mode: "hard" }, review_session: { enabled: true } };
  for (const command of ["gh pr create --title x", "saw task start --unit feature --unit-id b"]) {
    expect(sessionHook(cwd, config, { hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_input: { command } })).toBeUndefined();
  }
  const guard = readFileSync(join(root, "cli", "src", "guard.ts"), "utf8");
  expect(guard).not.toContain("spawn_review");
});

test("saw next, plan, start and roadmap print a deprecation note", () => {
  const cwd = mkdtempSync(join(tmpdir(), "saw-dep-"));
  const errs: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => errs.push(a.join(" "));
  try {
    for (const cmd of [["next"], ["plan"], ["start"], ["roadmap"]]) run(cmd, cwd);
  } finally {
    console.error = err;
  }
  for (const name of ["next", "plan", "start", "roadmap"]) expect(errs.some((l) => l.includes(`saw ${name} is deprecated`))).toBe(true);
});

test("saw migrate backs up, then rewrites every removed key", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-mig-"));
  const project = join(dir, "workflow.toml");
  const body = '[verify]\nrequire_review_evidence = "review_session"\n\n[review_session]\nenabled = true\n\n[sessions]\nnew_per = ["feature"]\nmode = "hard"\n\n[autopilot]\nenabled = true\n';
  writeFileSync(project, body);
  const paths = { global: join(dir, "g.toml"), project, local: join(dir, "l.toml") };
  const dry = migrate(paths, true);
  expect(readFileSync(project, "utf8")).toBe(body);
  expect(dry[0]!.set).toContainEqual(["verify.require_review_evidence", "signed"]);
  for (const k of ["review_session.enabled", "sessions.new_per", "sessions.mode", "autopilot.enabled"]) expect(dry[0]!.unset).toContain(k);
  migrate(paths, false);
  const after = readFileSync(project, "utf8");
  expect(after).toContain('require_review_evidence = "signed"');
  expect(after).not.toMatch(/review_session|\[sessions\]|autopilot/);
  const backups = readdirSync(dir).filter((f) => f.startsWith("workflow.toml.bak"));
  expect(backups.length).toBe(1);
  expect(readFileSync(join(dir, backups[0]!), "utf8")).toBe(body);
  // Nothing left to say afterwards.
  expect(migrate(paths, true)[0]!.set.length + migrate(paths, true)[0]!.unset.length).toBe(0);
});

test("saw migrate turns the folded mods off and carries their settings to the core keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-migmods-"));
  const claude = join(dir, "settings.json");
  writeFileSync(claude, JSON.stringify({
    enabledPlugins: { "context-guard@sams-agentic-workflow": true, "guardrail-hook@sams-agentic-workflow": true, "secrets-redactor@sams-agentic-workflow": true, "render@sams-agentic-workflow": true, "engineering@sams-agentic-workflow": true, "prompt-band@sams-agentic-workflow": true },
    pluginConfigs: { "context-guard@sams-agentic-workflow": { options: { warnPct: 60, forcePct: 85 } }, "secrets-redactor@sams-agentic-workflow": { options: { blockHardcoded: false } } },
  }));
  const global = join(dir, "config.toml");
  writeFileSync(global, "[features]\ntrail = true\n");
  const paths = { global, project: join(dir, "p.toml"), local: join(dir, "l.toml") };
  migrate(paths, false, ["global"], claude);
  const plugins = JSON.parse(readFileSync(claude, "utf8")).enabledPlugins;
  for (const m of ["context-guard", "guardrail-hook", "secrets-redactor", "render", "engineering"]) expect(plugins[`${m}@sams-agentic-workflow`]).toBe(false);
  expect(plugins["prompt-band@sams-agentic-workflow"]).toBe(true);
  expect(readdirSync(dir).some((f) => f.startsWith("settings.json.bak"))).toBe(true);
  const g = resolve(dir, {}, paths).config as { context: { force_at: number; suggest_compact_at: number[] }; branch: { enforce_names: boolean }; safety: { redact: boolean } };
  expect(g.context.force_at).toBe(0.85);
  expect(g.context.suggest_compact_at).toEqual([0.6]);
  expect(g.branch.enforce_names).toBe(true);
  expect(g.safety.redact).toBe(false);
});

test("the new guarded keys rank strict to loose, and a committed workflow.toml can't loosen them", () => {
  const loose: Record<string, unknown> = {
    "pr.autofix": true,
    "pr.open": "auto",
    "context.force_at": 0,
    "review.auto": false,
    "orchestrator.require_plan_mode": false,
    "orchestrator.review_docs_first": false,
    "orchestrator.max_usd": 100,
    "safety.redact": false,
  };
  const strict: Record<string, unknown> = { "pr.autofix": false, "pr.open": "ask", "context.force_at": 0.5, "review.auto": true, "orchestrator.require_plan_mode": true, "orchestrator.review_docs_first": true, "orchestrator.max_usd": 5, "safety.redact": true };
  const dir = mkdtempSync(join(tmpdir(), "saw-rank-"));
  const global = join(dir, "g.toml");
  // The user's own layer sets each key to a middle value: force_at 0.8, max_usd 15.
  writeFileSync(global, "[context]\nforce_at = 0.8\n");
  const toml = (vals: Record<string, unknown>): string => {
    const groups: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(vals)) {
      const [t, ...rest] = k.split(".");
      (groups[t!] ??= []).push(`${rest.join(".")} = ${JSON.stringify(v)}`);
    }
    return Object.entries(groups).map(([t, lines]) => `[${t}]\n${lines.join("\n")}\n`).join("\n");
  };
  const project = join(dir, "workflow.toml");
  writeFileSync(project, toml(loose));
  const r = resolve(dir, {}, { global, project, local: join(dir, "none.toml") });
  const flat = (k: string): unknown => k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], r.config);
  for (const k of Object.keys(loose)) {
    expect(guarded(k)).toBe(true);
    expect(flat(k)).not.toEqual(loose[k]);
    expect(r.warnings.some((w) => w.includes(k))).toBe(true);
  }
  writeFileSync(project, toml(strict));
  const s = resolve(dir, {}, { global, project, local: join(dir, "none.toml") });
  const sflat = (k: string): unknown => k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], s.config);
  for (const k of Object.keys(strict)) expect(sflat(k)).toEqual(strict[k]);
  expect(loosens("context.force_at", 0)).toBe(true);
  expect(loosens("pr.autofix", true)).toBe(true);
  expect(loosens("pr.autofix", false)).toBe(false);
});

test("the auto preset is soft except verify, reviews, safety and context saving", () => {
  for (const k of ["routing.mode", "tdd.mode", "tokens.mode", "style.mode", "trail.mode"]) expect(AUTOMATION_PRESET[k] ?? "soft").toBe("soft");
  expect(AUTOMATION_PRESET["verify.mode"]).toBe("hard");
  expect(AUTOMATION_PRESET["verify.require_review_evidence"]).toBe("signed");
  expect(AUTOMATION_PRESET["context.force_at"]).toBe(0.9);
  expect(AUTOMATION_PRESET["context.suggest_compact_at"]).toEqual([0.7]);
});

function adrRepo(status: string): { cwd: string; config: ReturnType<typeof resolve>["config"]; file: string } {
  const text = `# ADR 0002: x\n\n- Status: **${status}**\n- Date: 2026-01-01\n\n## Context\n\nBody line.\n`;
  const cwd = committedRepo("saw-adr-", { "workflow.toml": "", ".gitignore": ".saw/\n", "docs/decisions/0002-x.md": text }, "feat/x");
  const none = join(cwd, "none.toml");
  return { cwd, file: join(cwd, "docs", "decisions", "0002-x.md"), config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}
type Out = { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
const decide = (config: ReturnType<typeof resolve>["config"], cwd: string, input: Record<string, unknown>): Out =>
  guardHook(config, input as Parameters<typeof guardHook>[1], cwd)?.hookSpecificOutput as Out;

test("a completed, superseded or rejected ADR is locked except for its header links", () => {
  for (const status of ["completed", "superseded by 0007", "rejected"]) {
    const { cwd, config, file } = adrRepo(status);
    const body = decide(config, cwd, { tool_name: "Edit", tool_input: { file_path: file, old_string: "Body line.", new_string: "New body." } });
    expect(body?.permissionDecision).toBe("deny");
    expect(body?.permissionDecisionReason).toMatch(/saw adr unlock 2/);
    expect(decide(config, cwd, { tool_name: "Write", tool_input: { file_path: file, content: "# gone\n" } })?.permissionDecision).toBe("deny");
    // Header-only: the status and its links.
    expect(decide(config, cwd, { tool_name: "Edit", tool_input: { file_path: file, old_string: `- Status: **${status}**`, new_string: "- Status: **superseded by 0009**\n- Superseded by: [ADR 0009](0009-y.md)" } })?.permissionDecision).not.toBe("deny");
  }
  const open = adrRepo("accepted");
  expect(decide(open.config, open.cwd, { tool_name: "Edit", tool_input: { file_path: open.file, old_string: "Body line.", new_string: "New body." } })?.permissionDecision).not.toBe("deny");
}, 30_000);

test("a locked ADR can't be opened by moving its Status first, or written from the shell (security review)", () => {
  const { cwd, config, file } = adrRepo("completed");
  const edit = (old_string: string, new_string: string): string | undefined =>
    decide(config, cwd, { tool_name: "Edit", tool_input: { file_path: file, old_string, new_string } })?.permissionDecision;
  expect(edit("- Status: **completed**", "- Status: **proposed**")).toBe("deny");
  // Even if the working copy already lost its locked Status, HEAD still locks it.
  writeFileSync(file, readFileSync(file, "utf8").replace("**completed**", "**proposed**"));
  expect(edit("Body line.", "New body.")).toBe("deny");
  const sh = (command: string): string | undefined => decide(config, cwd, { tool_name: "Bash", tool_input: { command } })?.permissionDecision;
  expect(sh("sed -i s/Body/New/ docs/decisions/0002-x.md")).toBe("deny");
  expect(sh("echo x >> docs/decisions/0002-x.md")).toBe("deny");
  expect(sh("sed -i s/Body/New/ docs/decisions/*.md")).toBe("deny");
  expect(decide(config, cwd, { tool_name: "PowerShell", tool_input: { command: "Set-Content docs\\decisions\\0002-x.md x" } })?.permissionDecision).toBe("deny");
  expect(sh("cat docs/decisions/0002-x.md")).not.toBe("deny");
}, 30_000);

test("saw adr unlock, approved through the native ask, opens one ADR for the task", () => {
  const { cwd, config, file } = adrRepo("completed");
  startTask(cwd, "standard", "feature");
  const prev = process.env.CLAUDECODE;
  process.env.CLAUDECODE = "1";
  try {
    expect(run(["adr", "unlock", "2"], cwd)).not.toBe(0);
    const asked = decide(config, cwd, { tool_name: "Bash", permission_mode: "default", tool_input: { command: "saw adr unlock 2" } });
    expect(asked?.permissionDecision).toBe("ask");
    carryApproval(asked);
    expect(run(["adr", "unlock", "2"], cwd)).toBe(0);
  } finally {
    if (prev === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = prev;
  }
  expect(decide(config, cwd, { tool_name: "Edit", tool_input: { file_path: file, old_string: "Body line.", new_string: "New body." } })?.permissionDecision).not.toBe("deny");
  // A hand-written unlock doesn't count.
  const other = adrRepo("completed");
  mkdirSync(join(other.cwd, ".saw"), { recursive: true });
  writeFileSync(join(other.cwd, ".saw", "adr-unlocks.jsonl"), JSON.stringify({ n: 2, at: new Date().toISOString(), sig: "0".repeat(64) }) + "\n");
  expect(decide(other.config, other.cwd, { tool_name: "Edit", tool_input: { file_path: other.file, old_string: "Body line.", new_string: "x" } })?.permissionDecision).toBe("deny");
}, 30_000);

test("ADR 0005 is completed now that saw-org is in the marketplace", () => {
  const market = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8")) as { plugins: { name: string; source: unknown }[] };
  expect(market.plugins.find((p) => p.name === "saw-org")?.source).toBe("./plugins/saw-org");
  expect(readFileSync(join(root, "docs", "decisions", "0005-core-lifecycle-org-module.md"), "utf8")).toMatch(/^- Status: \*\*completed\*\*/m);
});
