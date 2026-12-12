// Owner addition to stage 1: the Stop gate doesn't repeat an unchanged block, and lets
// the agent stop quietly while a saw run is in flight.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolve } from "../src/config";
import { markRunning, recordCheck, runInFlight, startTask, stopGate } from "../src/task";
import { committedRepo } from "./helpers";

function repo(): { cwd: string; config: ReturnType<typeof resolve>["config"] } {
  const cwd = committedRepo("saw-stop-repeat-", { "workflow.toml": '[verify]\nallow_unconfigured = ["lint", "typecheck", "format", "build", "docs"]\n', ".gitignore": ".saw/\n", "a.ts": "export const a = 1;\n" }, "feat/x");
  const none = join(cwd, "none.toml");
  return { cwd, config: resolve(cwd, {}, { global: none, project: none, local: join(cwd, "workflow.toml") }).config };
}

const blocks = (a: ReturnType<typeof stopGate>): boolean => !!a && "decision" in a;

test("a repeat stop with nothing changed passes with a one-line status", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
  const again = stopGate(cwd, config, {});
  expect(blocks(again)).toBe(false);
  expect((again as { systemMessage: string }).systemMessage).toContain("nothing changed since the last stop");
});

test("an edit or a check result after a block blocks again", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
  // An edit to a file already changed: the status line is the same, the content isn't.
  writeFileSync(join(cwd, "a.ts"), "export const a = 3;\n");
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
  expect(blocks(stopGate(cwd, config, {}))).toBe(false);
  recordCheck(cwd, { name: "docs", status: "pass", how: "recorded", note: "docs updated" });
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
});

test("a saw run in flight lets the agent stop quietly; its marker goes when it ends", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  const done = markRunning(cwd, "test");
  expect(runInFlight(cwd)).toEqual(["test"]);
  expect(stopGate(cwd, config, {})).toBeUndefined();
  done();
  expect(runInFlight(cwd)).toEqual([]);
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
  // A marker left by a process that is gone doesn't count.
  writeFileSync(join(cwd, ".saw", "running", "lint.json"), JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
  expect(runInFlight(cwd)).toEqual([]);
});

test("a forged running marker or stop record (unsigned) changes nothing", () => {
  const { cwd, config } = repo();
  startTask(cwd, "standard", "feature");
  writeFileSync(join(cwd, "a.ts"), "export const a = 2;\n");
  mkdirSync(join(cwd, ".saw", "running"), { recursive: true });
  writeFileSync(join(cwd, ".saw", "running", "x.json"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  expect(runInFlight(cwd)).toEqual([]);
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
  const rec = JSON.parse(readFileSync(join(cwd, ".saw", "stop-block.json"), "utf8")) as { print: string };
  writeFileSync(join(cwd, ".saw", "stop-block.json"), JSON.stringify({ print: rec.print }));
  expect(blocks(stopGate(cwd, config, {}))).toBe(true);
});
