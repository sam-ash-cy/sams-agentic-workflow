// Plan 00 step 9: a PreCompact hook prints what the summary must keep (the task, the
// step, the open review findings), and a SessionStart with source "compact" puts the
// task state back. Under automation = "auto" the context nudge doesn't ask for a handoff.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactKeep, compactRestore } from "../src/compact";
import { resolve } from "../src/config";
import { nudgeFor } from "../src/context";
import { signReview } from "../src/signed-review";
import { setPhase, startTask } from "../src/task";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

const git = (cwd: string, ...args: string[]): void => {
  spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
};

const WAIVE = '[verify]\nallow_unconfigured = ["test", "lint", "typecheck", "format", "build", "docs"]\n';

function repo(toml = WAIVE): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-compact-"));
  git(cwd, "init", "-q", "-b", "feat/x");
  git(cwd, "config", "user.email", "t@example.com");
  git(cwd, "config", "user.name", "t");
  writeFileSync(join(cwd, "workflow.toml"), toml);
  writeFileSync(join(cwd, ".gitignore"), ".saw/\n");
  writeFileSync(join(cwd, "a.ts"), "export const a = 1;\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "init");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const failing = "Ran bun run test.\n```json\n" + JSON.stringify({
  verdict: "fail",
  findings: [
    { severity: "high", confidence: 95, file: "a.ts", line: 1, evidence: "the token is logged" },
    { severity: "low", confidence: 40, file: "a.ts", line: 1, evidence: "unsure" },
  ],
}) + "\n```";

test("PreCompact keeps the task, the step and the open review findings", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  setPhase(cwd, "review");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  const t = join(mkdtempSync(join(tmpdir(), "saw-t-")), "t.jsonl");
  writeFileSync(t, "");
  signReview(cwd, config, { agent_type: "security-reviewer", agent_id: "r1", last_assistant_message: failing, agent_transcript_path: t });
  const text = compactKeep(cwd, config)!;
  expect(text).toContain("standard / feature");
  expect(text).toContain("phase: review");
  expect(text).toContain("code-reviewer");
  expect(text).toContain("a.ts:1");
  expect(text).toContain("the token is logged");
  // Findings under the confidence floor were dropped when the verdict was signed.
  expect(text).not.toContain("unsure");
});

test("PreCompact says nothing with no task open", () => {
  const { cwd, config } = repo();
  expect(compactKeep(cwd, config)).toBeUndefined();
});

test("SessionStart after a compact puts the task state back; other sources don't", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  const back = compactRestore(cwd, config, "compact")!;
  expect(back).toContain("standard / feature");
  expect(back).toContain("saw task status");
  expect(compactRestore(cwd, config, "startup")).toBeUndefined();
  expect(compactRestore(cwd, config, "resume")).toBeUndefined();
});

test("no handoff prompt under auto; assisted keeps it", () => {
  const auto = repo().config;
  const n = nudgeFor(auto, 180000, [])!;
  expect(n.message).not.toContain("handoff");
  expect(n.message).toContain("/compact");
  const assisted = repo('automation = "assisted"\n').config;
  expect(nudgeFor(assisted, 180000, [])!.message).toContain("handoff");
});

test("hooks.json wires PreCompact to its own hook file", () => {
  const root = join(import.meta.dir, "..", "..");
  const hooks = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8")).hooks;
  expect(JSON.stringify(hooks.PreCompact)).toContain("hooks/run/pre-compact.ts");
  expect(existsSync(join(root, "hooks", "run", "pre-compact.ts"))).toBe(true);
});
