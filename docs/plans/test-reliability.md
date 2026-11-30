# Plan: fast, stable, diagnosable `cli/test`

Status: sharded runner and 9 converted helpers done (see Results and Update); the rest is open. Branch: `test/reliability`.

## Problem

CI (`windows-latest`, `macos-latest`) fails on bun's 5s per-test default. The stopgap (`timeout = 30000` in bunfig, PRs 98-100) hides slow tests and would hide hangs too. Failures are also hard to read in the CI log.

## Baseline (local Windows, `main` @ 4f57e0b, 2026-11-30)

`bun run test` equivalent with `--timeout 60000`: **446 tests, 54 files, 52.9s, 0 fail**. (The CI figure of ~660 tests / 72 files includes PR branches.)

Files by time (junit reporter): `verify-guard` 13.6s, `verify-gaps` 12.5s, `release` 6.3s, `workflow-additions` 2.9s, `subagent` 2.2s, `pr-body` 1.6s, `round3` 1.5s, `task` 1.3s. These 8 files are ~42s of the 53s; the other 46 files take about 1s each or less.

Slowest tests (s): release "dry run ... commits and tags" 5.2; "combination matrix" 2.5; verify-gaps "2: a normal flow" 2.3; "tierFloor: files, lines..." 2.3; "saw task --accept ..." 2.2; verify-guard "hard: saw task end ... needs --reason" 1.95; pr-body 1.55; session-start stale task 1.4; "below the floor" 1.3; then ~20 tests at 0.8-1.2s. CI runners are roughly 3-5x slower, which is how 1-2s locally becomes 5-7s.

## Causes (read from the helpers; to confirm per test with a spawn counter in step 1)

1. **Fresh git repo per test.** Each file defines its own `repo()` that runs `git init`, 3x `git config`, `git add`, `git commit` as 6 `Bun.spawnSync` calls (13 files do this). A spawn costs ~50-150ms on Windows, more on CI.
2. **Git spawns inside the code under test.** `gate`, `startTask`, `recordCheck`, `treeFingerprint`, `gitStatusHash`, `treeHash` each shell out to git; every guard/gate call in a test repeats them.
3. **Spawning `saw` itself.** Tests that go through the CLI start a new bun process (~150-400ms cold) instead of calling `run([...])` in-process.
4. **Tests that bundle many scenarios** (matrix, multi-step flows): one test holds 10-40 spawns.
5. No real timers or shared mutable state found as a cause so far.

## Fixes

1. **Shared git fixture** (`cli/test/helpers.ts`): build one template repo per process (6 spawns once), then `cpSync` it per test. Replace the 13 hand-rolled `repo()` helpers. Biggest single saving.
2. **In-process over spawn:** convert tests that spawn `saw` where `run([...])` (already used with `useStdin("")` in `setup.ts`) gives the same coverage; keep a few real-spawn smoke tests (CLI entry, hooks via stdin).
3. **Split the matrix test** into one test per tier/playbook so each has its own timeout and failure line.
4. **Integration group:** tests that must spawn processes (release flow, `bootstrap.ps1`, CLI entry) go in `cli/test/integration/` with `bun run test:integration`; `bun run test` stays unit-fast. CI runs both.
5. **Timeouts:** drop the blanket 30s. Default 10s; explicit per-test `{ timeout }` only on integration tests that earn it. Done last, once the slowest unit test is under 2s locally.
6. **Parallelism:** bun 1.3.11 runs files serially in one process, so `bun run test` shards the files over several `bun test` processes (`cli/test/run-sharded.ts`). Per-test temp dirs and a per-process `SAW_HOME` already isolate them.

## Diagnostics

- **Noise:** 'warning: no command is set for checks.test', saw hook chatter and deprecation lines come from the code under test writing to stderr. In the preload, buffer `process.stderr.write`/`console.warn` per test (`beforeEach`/`afterEach`) and print only if the test failed.
- **Failing spawn shows its context:** a `sawSpawn()` helper that wraps `Bun.spawnSync` and, on non-zero exit, throws with command, cwd, exit code, stdout, stderr.
- **Timeout message:** helpers record step timings (`git init took 1.2s`) and print them only when a test exceeds its budget.
- **CI log:** also emit `--reporter=junit` as an uploaded artifact so slow tests are findable.

## Docs

`docs/TESTING.md`: run one file (`bun test --preload ./cli/test/setup.ts cli/test/x.test.ts`), the unit suite, the integration group, finding slow tests (junit one-liner), helper conventions.

## Success criteria

- Local full suite from 53s to under 20s; no unit test over 2s locally; default timeout 15s (10s left no margin for the 2.5s tests on CI runners 3-5x slower), no blanket 30s.
- Before/after table of the 8 slow files and top 20 tests added to this note.
- Full green run on the worktree, total runtime reported.

## Risks

- Template-copy fixtures must not leak a developer's git config: set `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM` in the preload.
- In-process conversion must keep the guard paths only a real hook spawn exercises; keep the smoke tests.
- No `saw` safety guard is weakened; only fixture construction changes.

## Order of work

1. `helpers.ts` (git template, `sawSpawn`); convert `verify-guard`, `verify-gaps`, `release`; re-measure.
2. Convert remaining `repo()` helpers; split the matrix test.
3. Stderr buffering and failure context.
4. Integration group, timeouts, `docs/TESTING.md`.
5. Full run, before/after table.

## Questions for the owner

1. Integration group as a separate directory and script (recommended), or a name-tag filter in one script?
2. Default timeout after the fixes: bun's 5s or 10s? Recommend 10s for macOS CI headroom.
3. Land as one PR off `main`, with PRs 98-100 dropping their `timeout = 30000` after it merges?

## Results so far (local Windows)

| Measure | Before | After |
|---|---|---|
| Full suite | 52.9s (446 tests) | 38.7-43.2s (448 tests) |
| verify-guard + verify-gaps | 26.0s | 15.3s |
| Output lines in a passing run log | 492 | 7 |
| Default timeout | 5s (30s stopgap in PRs 98-100) | 15s, release flow test 30s |

Done: shared git template fixture (verify-guard, verify-gaps), treeFingerprint 4 to 2 git spawns, output silenced unless SAW_TEST_VERBOSE=1, bunfig timeout, docs/TESTING.md.
Open: convert the remaining ~20 hand-rolled repo() helpers, split the matrix test, cut how often the gate calls treeFingerprint (67 calls in 16 verify-guard tests), integration group, junit artifact in CI.
Known gaps: output is discarded, not buffered per failing test (bun exposes no per-test result in afterEach); GIT_CONFIG_GLOBAL cannot be set at runtime because bun does not pass process.env changes to children, so it must be set by the runner or CI environment.

## Update: sharded runner

`bun run test` now runs `cli/test/run-sharded.ts` (4 shards by default). On release/v2.0.0 (688 tests, 75 files): 94-117s serial -> 33.9s. Seven more files use `committedRepo` (review-cap, autonomy-v2, gate-v2, low-risk-verify, review-waive, security-fixes-v2, signed-review): 46s -> 28.7s of file time. `bun run test:serial` keeps the old single-process run.
