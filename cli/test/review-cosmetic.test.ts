// A signed review survives a change that only touches whitespace, line endings or a BOM,
// and the owner can waive several checks in one call.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "../src/config";
import { committedRepo } from "./helpers";
import { signedVerdict, signReview, waivedReviews, waiveReviews } from "../src/signed-review";
import { startTask } from "../src/task";

function repo(): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = committedRepo("saw-cosmetic-", { "workflow.toml": '[branch]\nbase = "main"\n', "a.ts": "export const a = 1;\n" }, "feat/x");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

function signPass(cwd: string, config: ReturnType<typeof resolve>["config"]): void {
  const t = join(mkdtempSync(join(tmpdir(), "saw-t-")), "t.jsonl");
  writeFileSync(t, "");
  const pass = "```json\n" + JSON.stringify({ verdict: "pass", findings: [] }) + "\n```";
  signReview(cwd, config, { agent_type: "code-reviewer", agent_id: "r", last_assistant_message: pass, agent_transcript_path: t });
}

test("a BOM or CRLF change after a review keeps the verdict", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "﻿export const a = 2;\n");
  signPass(cwd, config);
  expect(signedVerdict(cwd, task, "code_review")).toBe("pass");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\r\n");
  expect(signedVerdict(cwd, task, "code_review")).toBe("pass");
});

test("trailing whitespace can matter, so it still makes a review stale", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  signPass(cwd, config);
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;  \n");
  expect(signedVerdict(cwd, task, "code_review")).toBe("stale");
});

test("changing one non-UTF-8 byte for another is a real change", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), Buffer.from([0x78, 0xe9, 0x0a]));
  signPass(cwd, config);
  writeFileSync(join(cwd, "a.ts"), Buffer.from([0x78, 0xe8, 0x0a]));
  expect(signedVerdict(cwd, task, "code_review")).toBe("stale");
});

test("a lone CR turned into LF is a real change (a shell reads them differently)", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "// note\rexport const a = 2;\n");
  signPass(cwd, config);
  writeFileSync(join(cwd, "a.ts"), "// note\nexport const a = 2;\n");
  expect(signedVerdict(cwd, task, "code_review")).toBe("stale");
});

test("a real change after a review still makes it stale", () => {
  const { cwd, config } = repo();
  const task = startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  signPass(cwd, config);
  writeFileSync(join(cwd, "a.ts"), "export const a = 3; \n");
  expect(signedVerdict(cwd, task, "code_review")).toBe("stale");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  writeFileSync(join(cwd, "b.ts"), "\n");
  expect(signedVerdict(cwd, task, "code_review")).toBe("stale");
});

test("the owner waives several checks in one call", () => {
  const { cwd } = repo();
  const task = startTask(cwd, "standard", "feature");
  waiveReviews(cwd, task, ["code_review", "security_review"], "passed before a BOM-only change", { tty: true, env: {} });
  const w = waivedReviews(cwd, task);
  expect([...w.keys()].sort()).toEqual(["code_review", "security_review"]);
  expect(() => waiveReviews(cwd, task, ["code_review"], "x", { tty: true, env: { CLAUDECODE: "1" } })).toThrow();
});
