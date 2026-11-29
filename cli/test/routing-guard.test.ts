import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "../src/config";
import { guardHook } from "../src/guard";
import { routingEdit } from "../src/routing-guard";
import { currentTask, startTask } from "../src/task";

// Hard is opt-in; these tests exercise it unless they pass their own toml.
function config(toml = '[routing]\nmode = "hard"\n'): ReturnType<typeof resolve>["config"] {
  const dir = mkdtempSync(join(tmpdir(), "saw-rg-"));
  writeFileSync(join(dir, "workflow.toml"), toml);
  const none = join(dir, "none.toml");
  return resolve(dir, {}, { global: none, project: none, local: join(dir, "workflow.toml") }).config;
}
function repo(workflow = true): string {
  const cwd = mkdtempSync(join(tmpdir(), "saw-rg-"));
  if (workflow) writeFileSync(join(cwd, "workflow.toml"), "");
  return cwd;
}
const decision = (out: Record<string, unknown> | undefined): string | undefined => (out?.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

test("soft is the default: an edit with no task goes through", () => {
  const cwd = repo();
  expect(routingEdit(config(""), join(cwd, "src", "a.ts"), cwd)).toBeUndefined();
});

test("hard: an edit with no task opens a provisional task instead of denying", () => {
  const cwd = repo();
  expect(routingEdit(config(), join(cwd, "src", "a.ts"), cwd)).toBeUndefined();
  const task = currentTask(cwd);
  expect(task?.provisional).toBe(true);
  expect(task?.tier).toBe("standard");
});

test("an open task, soft mode, verify_hook off and non-saw projects let edits through", () => {
  const cwd = repo();
  const f = join(cwd, "a.ts");
  expect(routingEdit(config('[routing]\nmode = "soft"\n'), f, cwd)).toBeUndefined();
  expect(routingEdit(config("[features]\nverify_hook = false\n"), f, cwd)).toBeUndefined();
  expect(routingEdit(config(), f, repo(false))).toBeUndefined();
  expect(routingEdit(config(), undefined, cwd)).toBeUndefined();
  startTask(cwd, "standard", "feature");
  expect(routingEdit(config(), f, cwd)).toBeUndefined();
});

test("saw state, .claude, plan files and paths outside the repo are exempt", () => {
  const cwd = repo();
  for (const f of [".saw/task.json", ".claude/settings.json", "plans/x.md", join(tmpdir(), "elsewhere", "a.ts"), "../other/a.ts"]) {
    expect(routingEdit(config(), f.startsWith("/") || f.includes(":") ? f : join(cwd, f), cwd)).toBeUndefined();
  }
  expect(currentTask(cwd)).toBeUndefined();
  expect(routingEdit(config(), join(cwd, "notes", "plans.md"), cwd)).toBeUndefined();
  expect(currentTask(cwd)?.provisional).toBe(true);
});

test("guardHook opens the task for Edit, Write, MultiEdit and NotebookEdit, subagents too, instead of denying", () => {
  for (const input of [
    { tool_name: "Edit", tool_input: { file_path: "src/a.ts" } },
    { tool_name: "Write", tool_input: { file_path: "src/a.ts" } },
    { tool_name: "MultiEdit", tool_input: { file_path: "src/a.ts" } },
    { tool_name: "NotebookEdit", tool_input: { notebook_path: "n.ipynb" } },
    { tool_name: "Edit", agent_id: "sub-1", tool_input: { file_path: "src/a.ts" } },
  ]) {
    const cwd = repo();
    mkdirSync(join(cwd, "src"), { recursive: true });
    const t = input.tool_input as { file_path?: string; notebook_path?: string };
    const abs = { ...input, tool_input: t.file_path ? { file_path: join(cwd, t.file_path) } : { notebook_path: join(cwd, t.notebook_path!) } };
    expect(decision(guardHook(config(), abs, cwd))).not.toBe("deny");
    expect(currentTask(cwd)?.provisional).toBe(true);
  }
});
