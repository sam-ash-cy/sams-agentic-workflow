# Testing

Tests live in `cli/test` and run with bun (not npm).

```powershell
bun run test                                   # whole suite in parallel shards (about 35s on 12 cores)
bun run test:serial                            # one process, for debugging order or shared state
bun test --preload ./cli/test/setup.ts cli/test/task.test.ts          # one file
bun test --preload ./cli/test/setup.ts cli/test/task.test.ts -t "treeFingerprint"   # one test by name
$env:SAW_TEST_VERBOSE = "1"; bun test --preload ./cli/test/setup.ts cli/test/task.test.ts   # show hints, warnings and hook chatter
```

`bun run test` splits the files over `SAW_TEST_SHARDS` processes (default min(4, cpus)); a passing shard prints one line, a failing shard prints its full output. `bunfig.toml` preloads `cli/test/setup.ts` for every `bun test`: it points `SAW_HOME` at an empty folder, runs from an empty working directory and feeds in-process hooks an empty stdin so a test never blocks on a terminal.

## Reading a failure

- Passing runs are quiet; `setup.ts` silences `console.*` and `process.stdout/stderr` writes. Set `SAW_TEST_VERBOSE=1` to see them again. bun's own pass/fail lines and assertion diffs are unaffected.
- For git, use `gitOk(cwd, ...args)` from `cli/test/helpers.ts`: on failure it throws with the command, cwd, exit code, stdout and stderr.
- A timeout names the test. The default is 15s (passed by `run-sharded.ts` and `test:serial`; bun 1.3.11 ignores `timeout` in bunfig.toml, so a bare `bun test` gets 5s); a test that really needs longer sets its own, for example `test("...", () => {...}, 30_000)`. Do not raise the default.

## Writing fast tests

- Build a git repo with `committedRepo(prefix, files)` (helpers.ts): it builds one template per distinct file set per process and copies it, instead of six git spawns per test.
- Call `run([...])` in-process rather than spawning `saw`, except for a few smoke tests of the real entry point.
- Each git spawn costs 40-150ms on Windows and more on CI runners, so count them: `GIT_TRACE=<file>` in the shell logs every git command a run makes. (Bun does not pass a runtime change of `process.env` to children; set it before bun starts, or in a child as `task.test.ts` does.)

## Finding slow tests

```powershell
bun test --preload ./cli/test/setup.ts --path-ignore-patterns='mods/*/tests/**' --reporter=junit --reporter-outfile=junit.xml
```

Each `<testcase>` carries `time` in seconds and its `file`.
