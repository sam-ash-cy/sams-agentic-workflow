// Preloaded by every `bun test` (bunfig.toml at the repo root and in cli/): point the global layer at an empty dir, so the
// tests (and every saw they spawn) never read the real ~/.saw/config.toml.
// Bun.spawn* without an `env` option passes the environment saw started with, not this
// change: a test that spawns saw must pass `env: { ...process.env }`.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SAW_HOME = mkdtempSync(join(tmpdir(), "saw-home-"));
// A real trail on the machine stays out of the suite (saw init, doctor and SessionStart
// would run it); the trail tests clear this and put a fake trail on PATH.
process.env.SAW_NO_TRAIL = "1";
// Plan 01 acceptance 1: SAW_TEST_ORG=1 runs the whole suite with org.enabled = true in the
// global layer (and no SAW_ROLE); it must pass unchanged.
if (process.env.SAW_TEST_ORG === "1") {
  writeFileSync(join(process.env.SAW_HOME, "config.toml"), "[org]\nenabled = true\n");
  delete process.env.SAW_ROLE;
}
// The v1 suite runs as automation = "assisted" (the v1 defaults); automation.test.ts and
// the other v2 tests clear this to test the real "auto" default.
process.env.SAW_AUTOMATION = "assisted";
// Run from an empty directory, not this repo: guard calls that default to process.cwd()
// (the no-task verify guard hashes the working tree) must not read local edits; that
// made the suite slow and its results depend on the checkout. Verify-guard tests pass
// their own repo as cwd.
process.chdir(mkdtempSync(join(tmpdir(), "saw-cwd-")));
// In-process hook commands (run(["guard"]), run(["gate"])...) never read the runner's
// stdin: an open terminal or pipe there blocks forever. Spawned saws still get theirs.
const { useStdin } = await import("../src/main");
useStdin("");
