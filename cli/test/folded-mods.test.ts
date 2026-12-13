// Plan 15 A.5 / stage 1: guardrail-hook, pre-pr-gate, context-guard and secrets-redactor are
// folded into the core guard and hooks. One parity test per behaviour each mod had.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolve } from "../src/config";
import { contextHook, contextTokens } from "../src/context";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { DEFAULT_MODS } from "../src/mods";
import { detectSecrets, redactHook } from "../src/redact";
import { recordCheck, startTask } from "../src/task";
import { carryApproval, committedRepo, gitOk } from "./helpers";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  process.env.SAW_AUTOMATION = "assisted";
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

// Fake secrets built at run time, so this file holds none.
const FAKE = ["sk", "ant", "api03", "Zx8Qw2Lp9Rt4Vb7Nm1Kc5Hd3Fg6Js0Ty"].join("-");
const GH = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

function repo(toml: string, branch = "feat/x"): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = committedRepo("saw-fold-", { "workflow.toml": toml, ".gitignore": ".saw/\n", "a.ts": "export const a = 1;\n" }, branch);
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

type Out = { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> } | undefined;
const decide = (config: ReturnType<typeof resolve>["config"], cwd: string, input: Record<string, unknown>): Out =>
  guardHook(config, input as Parameters<typeof guardHook>[1], cwd)?.hookSpecificOutput as Out;

test("guardrail-hook: no commit or push from an auto-generated or badly named branch", () => {
  const { cwd, config } = repo("[branch]\nenforce_names = true\n", "claude/nice-hodgkin-31b3aa");
  for (const command of ['git commit -m "feat: x"', "git push -u origin HEAD"]) {
    const out = decide(config, cwd, { tool_name: "Bash", tool_input: { command } });
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toContain("claude/nice-hodgkin-31b3aa");
    expect(out?.permissionDecisionReason).toMatch(/git branch -m/);
  }
  gitOk(cwd, "branch", "-m", "feat/nice-name");
  expect(decide(config, cwd, { tool_name: "Bash", tool_input: { command: 'git commit -m "feat: x"' } })?.permissionDecision).not.toBe("deny");
}, 30_000);

test("guardrail-hook: a commit message with AI attribution is denied", () => {
  const { cwd, config } = repo("[branch]\nenforce_names = true\n");
  for (const msg of ["Co-Authored-By: Claude <noreply@anthropic.com>", "🤖 Generated with [Claude Code](https://claude.com)"]) {
    const out = decide(config, cwd, { tool_name: "Bash", tool_input: { command: `git commit -m "feat: x" -m "${msg}"` } });
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toMatch(/attribution/);
  }
}, 30_000);

test("pre-pr-gate: gh pr create waits for the pre_pr skills", () => {
  const { cwd, config } = repo('[pre_pr]\nskills = ["security-review"]\n');
  startTask(cwd, "standard", "feature");
  const out = decide(config, cwd, { tool_name: "Bash", tool_input: { command: 'gh pr create --title x --body y' } });
  expect(out?.permissionDecision).toBe("deny");
  expect(out?.permissionDecisionReason).toContain("skill:security-review");
  recordCheck(cwd, { name: "skill:security-review", status: "pass", how: "recorded", note: "clean" });
  expect(decide(config, cwd, { tool_name: "Bash", tool_input: { command: 'gh pr create --title x --body y' } })?.permissionDecisionReason ?? "").not.toContain("skill:");
}, 30_000);

function transcript(cwd: string, tokens: number): string {
  const path = join(cwd, "t.jsonl");
  writeFileSync(path, JSON.stringify({ message: { usage: { input_tokens: tokens } } }) + "\n");
  return path;
}

test("context-guard: the first prompt after /compact lifts the hold (the pre-compact usage is stale)", () => {
  const { cwd, config } = repo("[context]\nforce_at = 0.9\nwindow_tokens = 200000\n");
  const s = { session_id: "s1" };
  const path = transcript(cwd, 185000);
  contextHook(cwd, config, { ...s, transcript_path: path });
  const edit = { ...s, tool_name: "Edit", tool_input: { file_path: join(cwd, "a.ts"), old_string: "1", new_string: "2" } };
  expect(decide(config, cwd, edit)?.permissionDecision).toBe("deny");
  // /compact writes a boundary after the last usage; no assistant turn has run since.
  appendFileSync(path, JSON.stringify({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }) + "\n" + JSON.stringify({ type: "user" }) + "\n");
  expect(contextTokens(path)).toBe(0);
  contextHook(cwd, config, { ...s, transcript_path: path });
  expect(decide(config, cwd, edit)?.permissionDecision).not.toBe("deny");
  // A turn after the boundary counts again.
  appendFileSync(path, JSON.stringify({ message: { usage: { input_tokens: 30000 } } }) + "\n");
  expect(contextTokens(path)).toBe(30000);
});

test("context-guard: at context.force_at the guard holds work until /compact, /clear or saw context continue", () => {
  const { cwd, config } = repo("[context]\nforce_at = 0.9\nwindow_tokens = 200000\n");
  const s = { session_id: "s1" };
  const hook = contextHook(cwd, config, { ...s, transcript_path: transcript(cwd, 185000) }) as { systemMessage?: string } | undefined;
  expect(hook?.systemMessage).toMatch(/\/compact/);
  const edit = decide(config, cwd, { ...s, tool_name: "Edit", tool_input: { file_path: join(cwd, "a.ts"), old_string: "1", new_string: "2" } });
  expect(edit?.permissionDecision).toBe("deny");
  expect(edit?.permissionDecisionReason).toMatch(/context\.force_at/);
  expect(edit?.permissionDecisionReason).toMatch(/saw context continue/);
  // Reads, saw commands and a handoff note stay allowed; other sessions aren't held.
  expect(decide(config, cwd, { ...s, tool_name: "Read", tool_input: { file_path: join(cwd, "a.ts") } })?.permissionDecision).toBeUndefined();
  expect(decide(config, cwd, { ...s, tool_name: "Bash", tool_input: { command: "saw task status" } })?.permissionDecision).not.toBe("deny");
  expect(decide(config, cwd, { ...s, tool_name: "Write", tool_input: { file_path: join(cwd, "docs", "plans", "handoff-2026-12-09.md"), content: "x" } })?.permissionDecision).not.toBe("deny");
  expect(decide(config, cwd, { session_id: "s2", tool_name: "Edit", tool_input: { file_path: join(cwd, "a.ts"), old_string: "1", new_string: "2" } })?.permissionDecision).not.toBe("deny");
  // The owner carries on once (approved through the native ask).
  const prev = process.env.CLAUDECODE;
  process.env.CLAUDECODE = "1";
  try {
    carryApproval(decide(config, cwd, { ...s, tool_name: "Bash", permission_mode: "default", tool_input: { command: "saw context continue" } }));
    expect(run(["context", "continue"], cwd)).toBe(0);
  } finally {
    if (prev === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = prev;
  }
  expect(decide(config, cwd, { ...s, tool_name: "Edit", tool_input: { file_path: join(cwd, "a.ts"), old_string: "1", new_string: "2" } })?.permissionDecision).not.toBe("deny");
  // After /compact the next prompt measures a small context and lifts the hold.
  contextHook(cwd, config, { ...s, transcript_path: transcript(cwd, 30000) });
  expect(existsSync(join(cwd, ".saw", "context-hold.json")) ? JSON.parse(readFileSync(join(cwd, ".saw", "context-hold.json"), "utf8")).s1 : undefined).toBeUndefined();
}, 30_000);

test("secrets-redactor: an edit that hardcodes a new secret is denied; .env files and secrets already there are not", () => {
  const { cwd, config } = repo("");
  const write = decide(config, cwd, { tool_name: "Write", tool_input: { file_path: join(cwd, "src", "k.ts"), content: `export const key = "${FAKE}";\n` } });
  expect(write?.permissionDecision).toBe("deny");
  expect(write?.permissionDecisionReason).toMatch(/environment variable/);
  expect(write?.permissionDecisionReason).toMatch(/override: safety\.redact/);
  expect(decide(config, cwd, { tool_name: "Write", tool_input: { file_path: join(cwd, ".env.local"), content: `KEY=${FAKE}\n` } })?.permissionDecision).not.toBe("deny");
  writeFileSync(join(cwd, "b.ts"), `const key = "${FAKE}";\nconst n = 1;\n`);
  expect(decide(config, cwd, { tool_name: "Edit", tool_input: { file_path: join(cwd, "b.ts"), old_string: `const key = "${FAKE}";\nconst n = 1;`, new_string: `const key = "${FAKE}";\nconst n = 2;` } })?.permissionDecision).not.toBe("deny");
  const off = repo("[safety]\nredact = false\n");
  expect(decide(off.config, off.cwd, { tool_name: "Write", tool_input: { file_path: join(off.cwd, "k.ts"), content: `const k = "${FAKE}";\n` } })?.permissionDecision).not.toBe("deny");
}, 30_000);

test("secrets-redactor: secrets in MCP output become placeholders, and go back in the next tool's input", () => {
  const { cwd, config } = repo("");
  expect(detectSecrets(`token ${GH} here`).map((h) => h.value)).toEqual([GH]);
  const out = redactHook(cwd, config, { session_id: "r1", tool_name: "mcp__github__get_file", tool_response: { text: `the key is ${GH}` } }) as { hookSpecificOutput?: { updatedMCPToolOutput?: { text: string } } };
  const shown = out.hookSpecificOutput?.updatedMCPToolOutput?.text ?? "";
  expect(shown).not.toContain(GH);
  expect(shown).toContain("«SECRET_1»");
  // The model passes the placeholder on; the guard swaps the real value back in.
  const back = decide(config, cwd, { session_id: "r1", tool_name: "Bash", tool_input: { command: "curl -H 'Authorization: «SECRET_1»' https://api.github.com" } });
  expect(String(back?.updatedInput?.command)).toContain(GH);
  // Built-in tool output can't be rewritten by a hook: the agent is told not to repeat it.
  const bash = redactHook(cwd, config, { session_id: "r1", tool_name: "Bash", tool_response: { stdout: `x ${GH}` } }) as { hookSpecificOutput?: { additionalContext?: string } };
  expect(bash.hookSpecificOutput?.additionalContext).toMatch(/secret/i);
  // No tool may read the placeholder vault.
  expect(decide(config, cwd, { tool_name: "Bash", tool_input: { command: `cat ${join(process.env.SAW_HOME!, "redact", "r1.json")}` } })?.permissionDecision).toBe("deny");
}, 30_000);

test("the folded and dropped mods are gone; the three kept mods install by default", () => {
  const root = join(import.meta.dir, "..", "..");
  const market = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8")) as { plugins: { name: string }[] };
  const names = market.plugins.map((p) => p.name);
  for (const gone of ["guardrail-hook", "pre-pr-gate", "context-guard", "secrets-redactor", "trail-nudge", "context-saver", "render", "engineering"]) {
    expect(names).not.toContain(gone);
    expect(existsSync(join(root, "mods", gone))).toBe(false);
  }
  expect(names).toContain("saw-org");
  expect([...DEFAULT_MODS].sort()).toEqual(["dashboard-pane", "prompt-band", "workflow-pane"]);
  const hooks = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8"));
  expect(JSON.stringify(hooks.hooks.PostToolUse)).toContain("redact-hook");
});
