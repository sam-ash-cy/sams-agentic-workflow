# Handoff: plan 03 (dispatcher and runners), 2026-11-30

Branch `feat/v2-dispatcher-and-runners`, nothing committed. Stopped because the saw task hit hard mode (token budget).

## Done
- All plan 02 findings fixed with tests: S1-S6, D1-D6, the `events.ts` comment (`cli/test/bus-review-fixes.test.ts`, S1 in bus.test.ts, D2 in board.test.ts).
- Plan 03 steps 1-8 in `packages/org/src/` (PR #99 layout), `cli/src/headless.ts`, `prompts/assignment.md`, the config keys, schemas, docs, and manifests at 2.0.0-beta.4. See the plan's touch points.
- The last full `saw run test` had 732 passing and 2 failing (settings-key tests); both were fixed afterwards and pass when run on their own. `docs` recorded pass.
- trail check: 9 conflicts, all keyword false positives on the edit_global learning. Say so in the PR.

## To do next
1. Fix the code-review findings (verdict fail) in `packages/org/src/org.ts`, failing test first:
   - High: line ~140. The retries filter hides an item for good after a human unblocks it. Clear `retries[id]` when the item isn't blocked.
   - High: line ~172. A start() that throws never blocks or escalates at max_retries. Share the crash path.
   - Medium: `stop()` doesn't take the tick marker, so it races a tick. Medium: `stop()`'s ledger line lacks `team`. Medium: inbox-only picks use up slots in selectPicks.
   - Low: budget caps are checked once per tick.
2. Security reviewer: **fail**. Fix these first. S1, S4, S6 and D4 are confirmed closed.
   - H1: `saw org tick|run` starts `claude -p` sessions and worktrees with no guard rule. It ignores `features.parallel_sessions`, `features.worktrees` and `autonomy.actions.spawn_sessions`, and `--set runners.*` reaches it. Add a guard rule like SPAWN for `saw org tick|run`, check those keys in `realRunners`, and refuse `--set` of guard or runner keys.
   - H2: ROLE_SPOOF misses `env -u CLAUDECODE`, `unset`, `env -i` and `Remove-Item Env:`. Widen the rule, or make `who()` fail closed (for example, refuse `--as`/`--from` without a TTY).
   - H3: the S3 check uses the peer's `process` (transport-git.ts merge). Check against `mine.process`, and refuse a remote process change or an unknown process.
   - M1: message bodies go into the assignment unfenced. Put each in a delimited data block.
   Data reviewer: **fail**.
   - High: `stop()`/`resume()` in org.ts read, change and write dispatch.json without the tick marker, so a running tick overwrites `stopping` and brings stopped handles back. Those are then collected twice, which double-counts the ledger. Run them under the same exclusion as tick.
   - Medium: when two processes clear a stale `.tick` marker at once, two ticks can run. Use board.ts's O_EXCL `.break` scheme.
   - It checked board.ts locks (D1/D2/D4), subagents.json and the git merge, and found them fine.
   Scope reviewer: **pass**. It flags step 5 as partial (the subagent hook path), and says the autopilot tests weren't run by the reviewer (they passed in the main session with the preload). The security, scope and data reviewers were started; their verdicts came back after this handoff, or not at all. Re-run any that are missing (model opus).
3. One full `./bin/saw run test`, `/security-review`, record accept criteria, `saw task status`, `trail check`.
## Session 2 (2026-11-30): stopped on budget, no fixes written
- Failing tests added: `packages/org/test/org-review-fixes.test.ts` (code/data highs+mediums, H1 `runnerAllowed`, M1) and H1/H2/H3 cases in `cli/test/bus-review-fixes.test.ts`. Targeted run: 8 pass, 4 fail as expected.
- The TDD guard blocks code edits until a full `./bin/saw run test` records the failure; that run was killed before it finished. Run it first.
- Planned fixes: guard.ts `ORG_DISPATCH` action at spawn_sessions level + parallel_sessions deny + `--set runners|org.*` ask, and a broad `roleSpoof` (identity var or `env -i/-u` on a saw bus line); cli.ts export `runnerAllowed(config,id)`; transport-git `acceptRemoteItem` refuses a process change or no process, merge judges by `mine.process`; assignment fences each body in a backtick fence longer than any run in it; org.ts shared crash path for start throws, clear retries for non-blocked items, async tick marker with `.break` guard used by lockedTick/stop/resume (`{waitMs}`), team on stop's ledger line, tick passes no inbox picks.

4. Follow-ups: autopilot as a preset over the dispatcher; `subagent.ts` calling `subagentStopped`; the hook context showing `.saw/org/subagents.json`.
