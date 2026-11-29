// verify.low_risk: a diff that touches only low-risk files (docs, by default) owes
// verify.low_risk.run (none by default) instead of its tier's checks, so it can be
// committed with no test or review run. A code diff is gated as before. The owner's
// waiver (saw task waive) counts toward Verified for any check, not only reviews.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { waiveReview } from "../src/signed-review";
import { lowRiskReason, recordCheck, startTask, taskStatus } from "../src/task";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const HARD = '[checks]\ntest = "exit 0"\n[verify]\nmode = "hard"\nrequire_review_evidence = "signed"\n';

const git = (cwd: string, ...args: string[]): void => {
  Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
};

function repo(toml = HARD): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-lowrisk-"));
  writeFileSync(join(cwd, "workflow.toml"), toml);
  writeFileSync(join(cwd, ".gitignore"), ".saw/\n");
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(cwd, "README.md"), "# x\n");
  git(cwd, "init", "-q", "-b", "feat/x");
  git(cwd, "config", "user.email", "t@example.com");
  git(cwd, "config", "user.name", "t");
  git(cwd, "config", "commit.gpgsign", "false");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", "init");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const decision = (out: Record<string, unknown> | undefined): string | undefined => (out?.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;
const commit = (c: ReturnType<typeof resolve>["config"], cwd: string) => guardHook(c, { tool_name: "Bash", tool_input: { command: "git commit -m x" } }, cwd);

const capture = (f: () => number): { code: number; out: string } => {
  const log = console.log;
  const err = console.error;
  let out = "";
  console.log = (...a: unknown[]) => void (out += a.join(" ") + "\n");
  console.error = (...a: unknown[]) => void (out += a.join(" ") + "\n");
  try {
    return { code: f(), out };
  } finally {
    console.log = log;
    console.error = err;
  }
};

test("a docs-only diff is Verified with no test or review run, and the guard lets it commit", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  mkdirSync(join(cwd, "docs", "plans"), { recursive: true });
  writeFileSync(join(cwd, "docs", "plans", "next.md"), "# plan\n");
  const s = taskStatus(cwd, config, task);
  expect(s.label).toBe("Verified");
  expect(s.missing).toEqual([]);
  expect(s.lowRisk).toContain("docs-only");
  expect(decision(commit(config, cwd))).toBeUndefined();
  const { out } = capture(() => run(["task", "status"], cwd));
  expect(out).toContain("Verified");
  expect(out).toContain("low-risk");
}, 30_000);

test("a code diff is still gated: tests and reviews owed, commit denied", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  const s = taskStatus(cwd, config, task);
  expect(s.label).not.toBe("Verified");
  expect(s.lowRisk).toBeUndefined();
  expect(s.missing).toContain("test");
  expect(decision(commit(config, cwd))).toBe("deny");
}, 30_000);

test("markdown that changes behaviour (skills, agents, hooks, CLAUDE.md, CI) is not low risk", () => {
  const paths = ["skills/x/SKILL.md", "agents/reviewer.md", "hooks/readme.md", "CLAUDE.md", "sub/AGENTS.md", ".github/PULL_REQUEST_TEMPLATE.md", "prompts/handoff.md"];
  const { config } = repo();
  for (const p of paths) expect(lowRiskReason(config, "standard", new Map([[p, 3]]))).toBeUndefined();
  expect(lowRiskReason(config, "standard", new Map([["docs/a.md", 3], ["README.md", 1]]))).toContain("docs-only");
  expect(lowRiskReason(config, "standard", new Map())).toBeUndefined();
});

test("verify.low_risk.paths = [] turns the lane off", () => {
  const { cwd, config } = repo(HARD + "[verify.low_risk]\npaths = []\n");
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  expect(taskStatus(cwd, config, task).label).not.toBe("Verified");
}, 30_000);

test("verify.low_risk.run names the checks a low-risk diff still owes", () => {
  const { cwd, config } = repo('[checks]\ntest = "exit 0"\nlinks = "exit 0"\n[verify]\nmode = "hard"\n[verify.low_risk]\nrun = ["links"]\n');
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  expect(taskStatus(cwd, config, task).missing).toEqual(["links"]);
  recordCheck(cwd, { name: "links", status: "pass", how: "ran" });
  expect(taskStatus(cwd, config, task).label).toBe("Verified");
}, 30_000);

test("verify.low_risk.trivial_max_lines lets a tiny trivial code change through; off (0) by default", () => {
  const off = repo();
  const t1 = startTask(off.cwd, "trivial", "debug");
  writeFileSync(join(off.cwd, "a.ts"), "export const a = 2;\n");
  expect(taskStatus(off.cwd, off.config, t1).label).not.toBe("Verified");

  const on = repo(HARD + "[verify.low_risk]\ntrivial_max_lines = 5\n");
  const t2 = startTask(on.cwd, "trivial", "debug");
  writeFileSync(join(on.cwd, "a.ts"), "export const a = 2;\n");
  const s = taskStatus(on.cwd, on.config, t2);
  expect(s.label).toBe("Verified");
  expect(s.lowRisk).toContain("trivial");
  // A standard task, a sensitive path or a bigger change isn't covered by the trivial rule.
  expect(lowRiskReason(on.config, "standard", new Map([["a.ts", 2]]))).toBeUndefined();
  expect(lowRiskReason(on.config, "trivial", new Map([["src/auth/login.ts", 2]]))).toBeUndefined();
  expect(lowRiskReason(on.config, "trivial", new Map([["a.ts", 9]]))).toBeUndefined();
}, 30_000);

test("with no task open, docs-only loose changes may be committed; code changes may not", () => {
  const { cwd, config } = repo();
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  expect(decision(commit(config, cwd))).toBeUndefined();
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  expect(decision(commit(config, cwd))).toBe("deny");
}, 30_000);

test("the owner may waive a mechanical check too, and it counts toward Verified", () => {
  const { cwd, config } = repo('[checks]\ntest = "exit 0"\n[verify]\nmode = "hard"\n');
  const task = startTask(cwd, "trivial", "debug");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  const owed = taskStatus(cwd, config, task).missing;
  expect(owed).toContain("test");
  for (const check of owed) waiveReview(cwd, task, check, "one-line constant, checked by hand", { tty: true, env: {} });
  const s = taskStatus(cwd, config, task);
  expect(s.label).toBe("Verified");
  expect(s.overridden).toContainEqual({ check: "test", reason: "one-line constant, checked by hand" });
  expect(decision(commit(config, cwd))).toBeUndefined();
  expect(() => waiveReview(cwd, task, "rm -rf", "x", { tty: true, env: {} })).toThrow();
}, 30_000);

test("a committed workflow.toml can't widen the low-risk lane", () => {
  const cwd = mkdtempSync(join(tmpdir(), "saw-lowrisk-cfg-"));
  writeFileSync(join(cwd, "workflow.toml"), '[verify.low_risk]\npaths = ["**"]\nexclude = []\ntrivial_max_lines = 500\n');
  const none = join(cwd, "none.toml");
  const { config } = resolve(cwd, {}, { global: none, project: join(cwd, "workflow.toml"), local: none });
  const lr = (config.verify as { low_risk: { paths: string[]; exclude: string[]; trivial_max_lines: number } }).low_risk;
  expect(lr.paths).not.toContain("**");
  expect(lr.exclude.length).toBeGreaterThan(0);
  expect(lr.trivial_max_lines).toBe(0);
});

test("the schema describes verify.low_risk", async () => {
  const { workflowSchema } = await import("../src/schema");
  const verify = (workflowSchema().properties as Record<string, { properties: Record<string, { properties?: Record<string, unknown> }> }>).verify!;
  expect(Object.keys(verify.properties.low_risk?.properties ?? {}).sort()).toEqual(["exclude", "paths", "run", "trivial_max_lines"]);
});

test("code left dirty before the task started keeps a docs-only task gated", () => {
  const { cwd, config } = repo();
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "README.md"), "# x\n\nMore words.\n");
  const s = taskStatus(cwd, config, task);
  expect(s.lowRisk).toBeUndefined();
  expect(decision(commit(config, cwd))).toBe("deny");
}, 30_000);

test("only doc file types under docs/, and no markdown the code or the agent reads", () => {
  const { config } = repo();
  for (const p of ["docs/conf.py", "docs/.vitepress/config.ts", "docs/package.json", "docs/COMMANDS.md", "CLAUDE.local.md", "AGENTS.override.md", ".ai/rules/x.md", "x/rules/y.md", "a.instructions.md", "roles/dev.md", "org/roles/qa.md", "docs/about-me.md"]) {
    expect(lowRiskReason(config, "standard", new Map([[p, 3]]))).toBeUndefined();
  }
  expect(lowRiskReason(config, "standard", new Map([["docs/guide/a.md", 3]]))).toContain("docs-only");
});

test("the trivial rule never covers code dirty before the task, or untracked files", () => {
  const pre = repo(HARD + "[verify.low_risk]\ntrivial_max_lines = 5\n");
  writeFileSync(join(pre.cwd, "a.ts"), "export const a = 2;\n".repeat(50));
  const t1 = startTask(pre.cwd, "trivial", "debug");
  writeFileSync(join(pre.cwd, "README.md"), "# y\n");
  expect(taskStatus(pre.cwd, pre.config, t1).lowRisk).toBeUndefined();

  const fresh = repo(HARD + "[verify.low_risk]\ntrivial_max_lines = 5\n");
  const t2 = startTask(fresh.cwd, "trivial", "debug");
  writeFileSync(join(fresh.cwd, "blob.bin"), "x");
  expect(taskStatus(fresh.cwd, fresh.config, t2).lowRisk).toBeUndefined();
}, 30_000);

test("a binary file (0 counted lines) is never a tiny trivial change", () => {
  const { config } = repo(HARD + "[verify.low_risk]\ntrivial_max_lines = 5\n");
  expect(lowRiskReason(config, "trivial", new Map([["logo.png", 0]]))).toBeUndefined();
  expect(lowRiskReason(config, "trivial", new Map([["a.ts", 1], ["b.bin", 0]]))).toBeUndefined();
});
