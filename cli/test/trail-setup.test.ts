// Plan 14 WP9: trail is set up by saw init (9.2), asked for once at SessionStart (9.3),
// checked and repaired by saw doctor (9.5), rebuilt at task start when stale (9.6), and
// measured per task (9.8). A fake `trail` on PATH logs its arguments; FAKE_FRESH=0 makes
// `trail build --check` report a stale index.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { readTrailState, trailSaving } from "../src/trail";

const MAIN = join(import.meta.dir, "..", "src", "main.ts");

// The fake is a Bun script behind a per-platform launcher (sh, or .cmd on Windows), so
// the same logic runs on every CI runner.
function fakeTrail(): { bin: string; log: string } {
  const bin = mkdtempSync(join(tmpdir(), "saw-trail-bin-"));
  const log = join(bin, "calls.log");
  const script = join(bin, "fake.js");
  writeFileSync(script, `const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, a.join(" ") + "\\n");
const k = a.slice(0, 2).join(" ");
if (a[0] === "--version") console.log("trail 1.2.3");
else if (k === "init --agents") fs.mkdirSync("graft", { recursive: true });
else if (k === "build --check" && (process.env.FAKE_FRESH ?? "1") !== "1") process.exit(1);
`);
  if (process.platform === "win32") writeFileSync(join(bin, "trail.cmd"), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  else {
    writeFileSync(join(bin, "trail"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(join(bin, "trail"), 0o755);
  }
  return { bin, log };
}

// Plan 15 Part I: trail.mode is soft by default now; these tests cover the owner who sets it hard.
function repo(toml = '[trail]\nmode = "hard"\n'): string {
  const cwd = mkdtempSync(join(tmpdir(), "saw-trail-"));
  spawnSync("git", ["init", "-q", "-b", "feat/x"], { cwd });
  if (toml !== undefined) writeFileSync(join(cwd, "workflow.toml"), toml);
  return cwd;
}

function saw(cwd: string, args: string[], env: Record<string, string> = {}, stdin = ""): { code: number | null; out: string } {
  const e: Record<string, string | undefined> = { ...process.env, SAW_NO_PLUGIN: "1", ...env };
  // The v2 default (auto), not the preload's v1 "assisted".
  delete e.SAW_NO_TRAIL;
  delete e.SAW_AUTOMATION;
  // Windows spells it Path; with both keys set the child may see the inherited one.
  if (env.PATH) delete e.Path;
  const r = spawnSync(process.execPath, [MAIN, ...args], { cwd, env: e, input: stdin, encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const calls = (log: string): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
const withTrail = (bin: string): Record<string, string> => ({ PATH: `${bin}${delimiter}${process.env.PATH}` });
// git and bun, nothing else: no trail (or graft) on PATH.
const gitDir = (): string => dirname((spawnSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).stdout ?? "").trim().split(/\r?\n/)[0] ?? "");
const NO_TRAIL = { PATH: [dirname(process.execPath), gitDir()].join(delimiter) };

test("9.2: saw init runs trail init when trail is installed and there's no index", () => {
  const { bin, log } = fakeTrail();
  const cwd = repo();
  const r = saw(cwd, ["init"], withTrail(bin));
  expect(r.out).toContain("trail: ran `trail init --agents claude`");
  expect(calls(log)).toContain("init --agents claude");
  expect(readFileSync(join(cwd, ".gitignore"), "utf8")).toContain(".trail/cache/");
  // Already indexed: not run again.
  const again = saw(cwd, ["init"], withTrail(bin));
  expect(again.out).toContain("trail: index present");
  expect(calls(log).filter((c) => c.startsWith("init")).length).toBe(1);
}, 60_000);

test("9.2: saw init without trail names the install, and --dry-run / --no-trail run nothing", () => {
  const cwd = repo();
  expect(saw(cwd, ["init", "--dry-run"], NO_TRAIL).out).toContain("bun add -g @trailhq/trail-code");
  const { bin, log } = fakeTrail();
  expect(saw(repo(), ["init", "--dry-run"], withTrail(bin)).out).toContain("would run `trail init --agents claude`");
  saw(repo(), ["init", "--no-trail"], withTrail(bin));
  expect(calls(log).filter((c) => c.startsWith("init"))).toEqual([]);
}, 60_000);

test("9.3: SessionStart asks once, at startup, and caches the state for the guard", () => {
  const cwd = repo();
  const start = saw(cwd, ["session-start"], NO_TRAIL, JSON.stringify({ source: "startup", session_id: "s1" }));
  expect(start.out).toContain("trail isn't installed");
  expect(readTrailState(cwd)?.installed).toBe(false);
  // Not on resume or compact, and never from UserPromptSubmit.
  expect(saw(cwd, ["session-start"], NO_TRAIL, JSON.stringify({ source: "resume", session_id: "s1" })).out).not.toContain("trail");
  expect(saw(cwd, ["context"], NO_TRAIL, JSON.stringify({ prompt: "fix the login bug", session_id: "s1" })).out).not.toContain("trail isn't");
  // Ready: no line.
  const { bin } = fakeTrail();
  mkdirSync(join(cwd, "graft"));
  expect(saw(cwd, ["session-start"], withTrail(bin), JSON.stringify({ source: "startup", session_id: "s2" })).out).not.toContain("trail");
  expect(readTrailState(cwd)).toMatchObject({ installed: true, indexed: true, fresh: true });
  // Not a saw project: nothing.
  const plain = mkdtempSync(join(tmpdir(), "saw-trail-plain-"));
  expect(saw(plain, ["session-start"], NO_TRAIL, JSON.stringify({ source: "startup" })).out).not.toContain("trail isn't");
}, 60_000);

test("9.5: doctor reports version, index and freshness; --fix builds or rebuilds", () => {
  const { bin, log } = fakeTrail();
  const cwd = repo();
  const missing = saw(cwd, ["doctor", "--no-plugin"], withTrail(bin));
  expect(missing.out).toContain("trail: trail 1.2.3 · no index");
  expect(missing.out).toContain("problem: trail has no index");
  const fixed = saw(cwd, ["doctor", "--no-plugin", "--fix"], withTrail(bin));
  expect(fixed.out).toContain("fixed: ran `trail init --agents claude`");
  expect(fixed.out).toContain("index present, fresh");
  const stale = saw(cwd, ["doctor", "--no-plugin"], { ...withTrail(bin), FAKE_FRESH: "0" });
  expect(stale.out).toContain("index present, stale");
  expect(stale.out).toContain("problem: the trail index is stale");
  saw(cwd, ["doctor", "--no-plugin", "--fix"], { ...withTrail(bin), FAKE_FRESH: "0" });
  expect(calls(log)).toContain("build");
  expect(saw(repo(), ["doctor", "--no-plugin"], NO_TRAIL).out).toContain("trail: not installed");
}, 60_000);

test("9.6: task start rebuilds a stale index and leaves a fresh one alone", () => {
  const { bin, log } = fakeTrail();
  const cwd = repo();
  mkdirSync(join(cwd, "graft"));
  const stale = saw(cwd, ["task", "start", "--tier", "standard"], { ...withTrail(bin), FAKE_FRESH: "0" });
  expect(stale.out).toContain("trail: index was stale; rebuilt");
  expect(readTrailState(cwd)?.fresh).toBe(true);
  saw(cwd, ["task", "end", "--reason", "test"], withTrail(bin));
  const before = calls(log).filter((c) => c === "build").length;
  saw(cwd, ["task", "start", "--tier", "standard"], withTrail(bin));
  expect(calls(log).filter((c) => c === "build").length).toBe(before);
}, 60_000);

test("9.8: metrics record a trail call and doctor compares tokens with and without", () => {
  const { bin } = fakeTrail();
  const cwd = repo();
  mkdirSync(join(cwd, "graft"));
  saw(cwd, ["task", "start", "--tier", "standard"], withTrail(bin));
  writeFileSync(join(cwd, ".saw", "trail.json"), JSON.stringify({ task: JSON.parse(readFileSync(join(cwd, ".saw", "task.json"), "utf8")).started }));
  saw(cwd, ["task", "end", "--tokens", "1000", "--reason", "test"], withTrail(bin));
  saw(cwd, ["task", "start", "--tier", "standard"], withTrail(bin));
  saw(cwd, ["task", "end", "--tokens", "3000", "--reason", "test"], withTrail(bin));
  const metrics = readFileSync(join(cwd, ".saw", "metrics.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { trail?: boolean });
  expect(metrics.map((m) => m.trail)).toEqual([true, false]);
  expect(saw(cwd, ["doctor", "--no-plugin"], withTrail(bin)).out).toContain("tokens per task: 1000 with trail (1) vs 3000 without (1)");
  expect(trailSaving([{ tokens: 5, trail: true }])).toBeUndefined();
}, 60_000);
