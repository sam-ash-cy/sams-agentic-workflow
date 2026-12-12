// Plan 15 Part I: a fresh bootstrap profile ($SAW_HOME in a temp folder, the default "auto"
// preset) on an empty repo and on a repo with code. Only what exists at stage 1; each later
// stage adds its own assertions here.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layerPaths, resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { requiredChecks, startTask, taskSkills, JUDGEMENT_CHECKS } from "../src/task";
import { committedRepo } from "./helpers";

const root = join(import.meta.dir, "..", "..");
let home: string | undefined;
let automation: string | undefined;
beforeAll(() => {
  home = process.env.SAW_HOME;
  automation = process.env.SAW_AUTOMATION;
  process.env.SAW_HOME = mkdtempSync(join(tmpdir(), "saw-fresh-home-"));
  delete process.env.SAW_AUTOMATION;
});
afterAll(() => {
  process.env.SAW_HOME = home;
  if (automation === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = automation;
});

const REPOS: Record<string, Record<string, string>> = {
  empty: { "README.md": "# x\n" },
  code: { "package.json": JSON.stringify({ name: "x", scripts: { test: "bun test" } }), "src/a.ts": "export const a = 1;\n", "src/a.test.ts": "import { test } from 'bun:test';\ntest('a', () => {});\n" },
};

for (const [kind, files] of Object.entries(REPOS)) {
  test(`fresh profile, ${kind} repo: init, a first edit and a first task are not blocked; doctor is clean`, () => {
    const cwd = committedRepo(`saw-fresh-${kind}-`, files, "main");
    expect(run(["init"], cwd)).toBe(0);
    const config = resolve(cwd, {}, layerPaths(cwd)).config;
    // An ordinary first edit, before any task: never denied by a default.
    for (const input of [
      { tool_name: "Write", session_id: "s", tool_input: { file_path: join(cwd, "src", "b.ts"), content: "export const b = 2;\n" } },
      { tool_name: "Bash", session_id: "s", tool_input: { command: "git status" } },
      { tool_name: "Bash", session_id: "s", tool_input: { command: "saw task start --tier standard --playbook feature --branch feat/first" } },
    ]) {
      const out = guardHook(config, input, cwd)?.hookSpecificOutput as { permissionDecision?: string } | undefined;
      expect(out?.permissionDecision).not.toBe("deny");
    }
    expect(run(["task", "start", "--tier", "standard", "--playbook", "feature", "--branch", "feat/first"], cwd)).toBe(0);
    // Every required check has a command or is allowed unconfigured (with the hint to set one up).
    const checks = (config.checks ?? {}) as Record<string, string>;
    const allowed = ((config.verify as { allow_unconfigured?: string[] }).allow_unconfigured ?? []);
    for (const name of requiredChecks(config, "standard").filter((n) => !JUDGEMENT_CHECKS.includes(n) && !n.startsWith("skill:"))) {
      expect(Boolean(checks[name]) || allowed.includes(name)).toBe(true);
    }
    if (kind === "code") expect(checks.test).toBeTruthy();
    expect(readFileSync(join(cwd, "workflow.toml"), "utf8")).toContain("/setup-tests-and-workflows");
    // Every default playbook skill names a skill, never an agent, and never the removed engineering plugin.
    const playbooks = Object.keys((config.task_skills ?? {}) as Record<string, string[]>).filter((p) => p !== "plan");
    for (const p of playbooks) for (const s of taskSkills(config, "complex", p)) {
      expect(s.startsWith("engineering:")).toBe(false);
      expect(s).not.toMatch(/reviewer$|^implementer$|^researcher$/);
    }
    expect(run(["doctor", "--no-plugin"], cwd)).toBe(0);
  }, 60_000);
}

test("bootstrap.sh and bootstrap.ps1 do the same steps", () => {
  const sh = readFileSync(join(root, "bootstrap.sh"), "utf8");
  const ps = readFileSync(join(root, "bootstrap.ps1"), "utf8");
  for (const script of [sh, ps]) {
    expect(script).not.toMatch(/engineering@/);
    expect(script).toContain("@trailhq/trail-code");
    for (const mod of ["prompt-band", "dashboard-pane", "workflow-pane"]) expect(script).toContain(mod);
    expect(script).toContain("mattpocock-skills");
    expect(script).toContain("saw-workflow.md");
    expect(script).toContain("config.toml");
    expect(script).toMatch(/saw"? doctor|saw\.cmd"? doctor|doctor/);
  }
  // The same step markers, in the same order.
  const steps = (s: string): string[] => [...s.matchAll(/step:\s*([a-z-]+)/g)].map((m) => m[1]!);
  expect(steps(sh).length).toBeGreaterThan(4);
  expect(steps(ps)).toEqual(steps(sh));
});

test("the engineering plugin is gone from saw deps, the lock and the docs", () => {
  const lock = readFileSync(join(root, "deps.lock.toml"), "utf8");
  expect(lock).not.toMatch(/knowledge-work-plugins/);
  const src = readdirSync(join(root, "cli", "src")).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(root, "cli", "src", f), "utf8")).join("\n");
  expect(src).not.toMatch(/engineering:(documentation|architecture|system-design|testing-strategy|debug|tech-debt|code-review)/);
  for (const doc of ["README.md", "docs/COMMANDS.md"]) if (existsSync(join(root, doc))) expect(readFileSync(join(root, doc), "utf8")).not.toMatch(/engineering@sams-agentic-workflow/);
});
