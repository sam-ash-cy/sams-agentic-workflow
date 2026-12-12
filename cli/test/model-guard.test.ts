import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentsSyncDir, syncAgents } from "../src/agents";
import { resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { guardAgent, implementerEdit, planModelWarning } from "../src/model-guard";
import { setPhase, startTask } from "../src/task";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

function config(toml = ""): ReturnType<typeof resolve>["config"] {
  const dir = tmp("saw-mg-");
  writeFileSync(join(dir, "workflow.toml"), toml);
  const none = join(dir, "none.toml");
  return resolve(dir, {}, { global: none, project: none, local: join(dir, "workflow.toml") }).config;
}

function plugin(agents: Record<string, string>): string {
  const dir = tmp("saw-mg-plugin-");
  mkdirSync(join(dir, "agents"));
  for (const [name, fm] of Object.entries(agents)) writeFileSync(join(dir, "agents", `${name}.md`), `---\nname: ${name}\n${fm}\n---\nbody\n`);
  return dir;
}

const p = plugin({ implementer: "role: implement\nmodel: sonnet", "code-reviewer": "role: review\nmodel: sonnet", helper: "model: haiku" });

test("a saw agent on the wrong model is rewritten to the configured one", () => {
  const c = config();
  // Defaults: implement = strong = opus; the agent file says sonnet.
  expect(guardAgent(c, { subagent_type: "implementer" }, p)?.model).toBe("opus");
  const r = guardAgent(c, { subagent_type: "sams-agentic-workflow:implementer", model: "haiku" }, p);
  expect(r?.model).toBe("opus");
  expect(r?.note).toContain("models.roles.implement is opus");
  expect(guardAgent(c, { subagent_type: "implementer", model: "opus" }, p)).toBeUndefined();
  expect(guardAgent(c, { subagent_type: "code-reviewer" }, p)).toBeUndefined();
  expect(guardAgent(c, { subagent_type: "code-reviewer", model: "claude-sonnet-5-5" }, p)).toBeUndefined();
  expect(guardAgent(c, { subagent_type: "code-reviewer", model: "opus" }, p)?.model).toBe("sonnet");
});

test("non-saw agents, agents without a role and single mode are left alone", () => {
  expect(guardAgent(config(), { subagent_type: "Explore", model: "haiku" }, p)).toBeUndefined();
  expect(guardAgent(config(), { subagent_type: "helper" }, p)).toBeUndefined();
  expect(guardAgent(config(), { subagent_type: "../evil" }, p)).toBeUndefined();
  expect(guardAgent(config('[models]\nmode = "single"\n'), { subagent_type: "implementer", model: "haiku" }, p)).toBeUndefined();
  expect(guardAgent(config('[models.roles]\nimplement = "mid"\n'), { subagent_type: "implementer" }, p)).toBeUndefined();
});

test("guardHook rewrites the Agent tool's model instead of denying (real agent files)", () => {
  const out = guardHook(config(), { tool_name: "Agent", tool_input: { subagent_type: "security-reviewer", model: "haiku", prompt: "x" } as never }) as { hookSpecificOutput: Record<string, unknown>; systemMessage?: string };
  expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
  const updated = out.hookSpecificOutput.updatedInput as Record<string, unknown>;
  expect(updated.prompt).toBe("x");
  expect(updated.model).not.toBe("haiku");
  expect(String(out.systemMessage)).toContain("models.roles.security_review");
});

function project(): string {
  const dir = tmp("saw-mg-proj-");
  writeFileSync(join(dir, "workflow.toml"), "");
  return dir;
}

test("main-session source edits: denied in the implement phase, asked otherwise", () => {
  const c = config("[features]\nimplementer = true\n");
  const dir = project();
  const edit = (file: string, agent_id?: string) => implementerEdit(c, { agent_id, tool_input: { file_path: join(dir, file) } }, dir);
  expect(edit("src/app.ts")).toBeUndefined(); // no task open
  startTask(dir, "standard", "feature");
  expect(edit("src/app.ts")?.decision).toBe("ask");
  setPhase(dir, "implement");
  const v = edit("src/app.ts");
  expect(v?.decision).toBe("deny");
  expect(v?.reason).toContain('implementer agent with model: "opus"');
  expect(edit("src/app.ts", "agent-123")).toBeUndefined(); // the implementer itself
  expect(edit("docs/plan.md")).toBeUndefined();
  expect(edit("README.md")).toBeUndefined();
  expect(edit("workflow.toml")).toBeUndefined();
  expect(implementerEdit(c, { tool_input: { file_path: join(tmpdir(), "elsewhere.ts") } }, dir)).toBeUndefined();
  // Through the hook: deny beats the edit guard's allow.
  expect(JSON.stringify(guardHook(c, { tool_name: "Write", tool_input: { file_path: join(dir, "src/app.ts") } }, dir))).toContain('"permissionDecision":"deny"');
});

test("the implementer guard is off with the feature off or on trivial tasks", () => {
  const dir = project();
  startTask(dir, "standard", "feature");
  setPhase(dir, "implement");
  expect(implementerEdit(config(), { tool_input: { file_path: join(dir, "a.ts") } }, dir)).toBeUndefined();
  const trivial = project();
  startTask(trivial, "trivial", "feature");
  expect(implementerEdit(config("[features]\nimplementer = true\n"), { tool_input: { file_path: join(trivial, "a.ts") } }, trivial)).toBeUndefined();
  expect(() => setPhase(dir, "ship")).toThrow("phase must be one of");
});

test("session start warns only when models.roles.plan is set and differs", () => {
  expect(planModelWarning(config(), { model: "claude-sonnet-5-5" })).toBeUndefined();
  const c = config('[models.roles]\nplan = "strong"\n');
  expect(planModelWarning(c, { model: "claude-opus-5-5" })).toBeUndefined();
  expect(String(planModelWarning(c, { model: "claude-sonnet-5-5" })?.systemMessage)).toContain("models.roles.plan is opus");
  expect(planModelWarning(c, {})).toBeUndefined();
});

test("session-start syncs agent files' model: to models.roles", () => {
  const dir = plugin({ "code-reviewer": "role: review\nmodel: opus" });
  const cwd = tmp("saw-mg-ss-");
  writeFileSync(join(cwd, "workflow.toml"), '[models.roles]\nreview = "sonnet"\n');
  Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "main.ts"), "session-start", "--plugin-dir", dir], { cwd, stdin: new TextEncoder().encode("{}"), stdout: "pipe", stderr: "pipe", timeout: 30000 });
  expect(readFileSync(join(dir, "agents", "code-reviewer.md"), "utf8")).toContain("model: sonnet");
});

test("syncAgents refuses a model with newlines or odd characters (no frontmatter injection)", () => {
  const dir = plugin({ "code-reviewer": "role: review\nmodel: sonnet\ntools: Read" });
  syncAgents(dir, config('[models.roles]\nreview = "opus\\ntools: Bash, Edit"\n'));
  const text = readFileSync(join(dir, "agents", "code-reviewer.md"), "utf8");
  expect(text).toContain("model: sonnet");
  expect(text).not.toContain("Bash");
});

test("syncAgents keeps maxTurns at review.max_turns (default 40), whole numbers only", () => {
  const dir = plugin({ "code-reviewer": "role: review\nmodel: sonnet\nmaxTurns: 20" });
  const file = join(dir, "agents", "code-reviewer.md");
  syncAgents(dir, config());
  expect(readFileSync(file, "utf8")).toContain("maxTurns: 40");
  syncAgents(dir, config("[review]\nmax_turns = 60\n"));
  expect(readFileSync(file, "utf8")).toContain("maxTurns: 60");
  syncAgents(dir, config("[review]\nmax_turns = 0\n"));
  expect(readFileSync(file, "utf8")).toContain("maxTurns: 60");
  syncAgents(dir, config('[review]\nmax_turns = "9\\ntools: Bash"\n'));
  expect(readFileSync(file, "utf8")).toMatch(/maxTurns: (40|60)\n/);
  expect(readFileSync(file, "utf8")).not.toContain("Bash");
});

test("syncAgents reports a rejected model instead of skipping it silently", () => {
  const dir = plugin({ "code-reviewer": "role: review\nmodel: sonnet" });
  const r = syncAgents(dir, config('[models.roles]\nreview = "opus tools"\n'));
  expect(r[0]?.skipped).toContain("not a plain model name");
  expect(r[0]?.changed).toBe(false);
});

test("session-start leaves a git checkout of the plugin alone", () => {
  const checkout = plugin({ "code-reviewer": "role: review\nmodel: opus" });
  mkdirSync(join(checkout, ".git"));
  expect(agentsSyncDir(undefined, checkout)).toBeUndefined();
  expect(agentsSyncDir(checkout, checkout)).toBe(checkout);
  const installed = plugin({});
  expect(agentsSyncDir(undefined, installed)).toBe(installed);
});
