// Plan 14 WP0: saw must be runnable from a fresh install, and tests must never touch the
// real saw home (they once left 32 temp dirs in the user's projects.json).
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const inTmp = (p: string): boolean => realpathSync(p).startsWith(realpathSync(tmpdir()));

test("0.1: bin/saw and bin/saw.cmd are committed with the exec bit", () => {
  const r = spawnSync("git", ["ls-files", "-s", "bin/saw", "bin/saw.cmd"], { cwd: ROOT, encoding: "utf8" });
  expect(r.status).toBe(0);
  const modes = Object.fromEntries(r.stdout.trim().split("\n").map((l) => [l.split("\t")[1], l.split(" ")[0]]));
  expect(modes).toEqual({ "bin/saw": "100755", "bin/saw.cmd": "100755" });
});

test("0.2: the shared setup points SAW_HOME at a temp dir, never the real one", () => {
  const home = process.env.SAW_HOME!;
  expect(home).toBeTruthy();
  expect(inTmp(home)).toBe(true);
  expect(resolve(home)).not.toBe(join(homedir(), ".saw"));
});

test("0.2: a saw spawned with Bun.spawnSync and no env inherits the temp SAW_HOME", () => {
  const r = Bun.spawnSync([process.execPath, "-e", "console.log(process.env.SAW_HOME ?? '')"], { stdout: "pipe" });
  expect(r.stdout.toString().trim()).toBe(process.env.SAW_HOME!);
});

// setup.ts only patches Bun.spawn/spawnSync; Bun's `$` shell would still pass the runner's
// original env (no temp SAW_HOME) to a spawned saw.
test("0.2: no test or source file imports Bun's $ shell", () => {
  const offenders = [...new Bun.Glob("cli/{src,test}/**/*.ts").scanSync(ROOT)].filter((f) =>
    /import\s*\{[^}]*\$[^}]*\}\s*from\s*["']bun["']/.test(readFileSync(join(ROOT, f), "utf8")),
  );
  expect(offenders).toEqual([]);
});

// A plain `bun test <file>` (no --preload flag) is how agents run one file; bunfig.toml must
// still load the setup, or that run writes to the real registry.
test("0.2: plain bun test from the repo root still isolates SAW_HOME", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-iso-"));
  const file = join(dir, "probe.test.ts");
  writeFileSync(file, 'import { test } from "bun:test";\ntest("probe", () => { console.log("SAW_HOME=" + process.env.SAW_HOME); });\n');
  const env = { ...process.env, SAW_TEST_VERBOSE: "1" }; // the probe prints SAW_HOME; setup.ts would silence it
  delete env.SAW_HOME;
  const r = spawnSync(process.execPath, ["test", file], { cwd: ROOT, env, encoding: "utf8", timeout: 60000 });
  const m = (r.stdout + r.stderr).match(/SAW_HOME=(\S+)/);
  expect(m?.[1]).toBeTruthy();
  expect(inTmp(m![1]!)).toBe(true);
}, 60000);
