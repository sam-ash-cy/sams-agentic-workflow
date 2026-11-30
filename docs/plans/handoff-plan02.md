# Handoff: plan 02 (bus and board), 2026-11-29

Branch `feat/v2-bus-and-board`, nothing committed. Stopped because the saw task hit its hard-mode token budget. Stopped at a safe point: all new and touched tests pass, and no review fix has been started.

## Done

Implementation:
- New: `cli/src/org/board.ts`, `bus.ts`, `bus-commands.ts`, `transport-fs.ts`, `transport-git.ts`, `transport-github.ts`.
- Changed: `cli/src/defaults.ts`, `events.ts` (`appendJsonLine`), `guard.ts` (`bus_push`/`bus_post` actions), `main.ts` (dispatch and USAGE), `metrics.ts` (`busMetrics`, `TaskMetric.bus`), `sanitize.ts` (`secretLabels`, `redactText`), `org/schemas.ts`.
- Schemas: `schema/item.schema.json`, `schema/message.schema.json`, and a regenerated `schema/workflow.schema.json`.
- Tests: `cli/test/board.test.ts`, `bus.test.ts`, `bus-transport.test.ts` (contract suite across fs, git and a faked github), `board-concurrency.test.ts` (4 real processes x 50 runs). All 38 pass. The existing settings, config, org-kernel, sanitize, metrics, events, docs, autonomy, security, dashboard-settings, plugin-version and release tests pass too.

Docs and version:
- `docs/COMMANDS.md`: rows for the new commands, plus a `[bus]`/`[board]` keys reference.
- `docs/FEATURES.md`: a "Bus and board" section.
- `docs/decisions/0003-saw-org-orphan-branch.md`.
- Every manifest is at 2.0.0-beta.3.

Recorded in the saw task:
- `docs` pass.
- Acceptance criteria accept:1-6 added, but not recorded.

## Session 2 progress (2026-11-29)

- New saw task (complex/feature), accept:1-6 re-added.
- Findings 1-12 fixed with failing tests first. New module `cli/src/org/records.ts` (message/ack shape checks, bus-only secret patterns, `acceptRemoteMessage`). Tombstones in `transport-fs.ts` (`prunedThreads`, `tombstoneThreads`, `mergeTombstones`). `validItem` in `board.ts`. Docs: COMMANDS.md, FEATURES.md, ADR 0003.
- Targeted tests: 53 pass. `docs` recorded pass. Finding 13 (leases live in `board.ts`, not `session-state.ts`) is a PR-note item only.
- Reviewers were started with opus; this session stopped (token budget, hard mode) before their results came back, so no review verdict has been recorded yet. The scope reviewer hit its turn limit without a report.
- Next session: open a new saw task, re-add accept:1-6, re-run the four reviewers (opus) on the diff and fix what they find. Then run one full `./bin/saw run test`, `/security-review`, record accept:1-6 (tests named "acceptance N" in board.test.ts, bus.test.ts, bus-transport.test.ts, board-concurrency.test.ts), `./bin/saw task status`, `trail check`.
- The scope reviewer reported late with a **pass**, but under the ended task, so re-run it. Its findings:
  - Low: `events.ts` `appendJsonLine` was extracted "for the bus", but `transport-fs.ts` `appendLine` now writes its own lines. Correct the comment or drop the extraction.
  - Info: the plan names `cli/src/org/inbox.ts`, but `inbox()` lives in `bus.ts`. Note that in the PR next to finding 13.
- The data reviewer reported late with a **pass**, also under the ended task, so re-run it. Its findings, all still to fix:
  - D1, medium: on Windows, an EPERM on rename right after `addItem` can outlast `retry`. It happened once in a targeted run (board.test.ts:107) and passed on rerun. Lengthen the rename retry, and have `writeJsonAtomic` unlink its temp file when the rename fails.
  - D2, medium: `addItem` and `updateItem` write without `validItem`, but reads reject what fails it, so the item vanishes. Examples: a title with a newline, `--accept` over 1000 characters, `--as ""`. Validate before writing, and use `Object.hasOwn` for KINDS (`--kind toString` gets through today).
  - D3, medium: in `acceptRemoteItem`, when a peer's higher rev wins, the owner's own human evidence is dropped. Re-add `mine`'s human evidence that theirs lacks.
  - D4, medium: in `breakLock`, a fourth process can take the lock between the rename-aside and the link back, which leaves two holders. Release also unlinks without checking its token. Check the token on release, and use a scheme where a breaker never takes a live lock (for example, an O_EXCL `lock.break` file).
  - D5, low: a send to a tombstoned thread is accepted and then silently lost. Refuse it in `sendMessage`.
  - D6, low: `transport-github.ts` adds keys of rejected comments to `remote`, so a forged ack blocks the real one from being mirrored. Only add keys of accepted records.
- The security reviewer reported a **fail** after the task ended (it didn't run tests). Fix S1 first. Its findings:
  - S1, high: `saw bus sync --set safety.push=allow --set autonomy.actions.push=allow` pushes without the guard asking, because the guard matches only `--push`/`--post` and `publishLevel` reads the `--set` override layer. The same goes for github via `--set bus.transport=github --set features.bus_github=true --set autonomy.actions.bus_post=allow`. Fix: have the guard treat a `saw bus sync` carrying `--set` of `safety.`, `autonomy.`, `features.` or `bus.` keys like `--push`, or have `syncBus` ignore override values for those keys.
  - S2, medium: `who()` trusts `SAW_ROLE`/`CLAUDECODE` from the command's own environment, so `SAW_ROLE=reviewer saw board evidence <id> review:reviewer pass` signs another role's gate. Consider a guard rule for inline `SAW_ROLE=`/`CLAUDECODE=` prefixes on saw commands, or document it as a known limit.
  - S3, medium: merge adopts a peer item with a higher rev at any stage or state, so a peer can skip a human gate by pushing the item already past it. Keep the local copy when the remote one is beyond a human-gated stage this copy hasn't passed.
  - S4, low: remote acks with `by: human` are kept, so a peer can clear the owner's inbox. Drop them in `acceptRemoteRecords`.
  - S5, low: the same lock race as D4.
  - S6, low: `--body-file` follows a symlink out of the project. Check `realpathSync` against `realpathSync(cwd)`.
- The code reviewer reported a **fail** (53 tests pass). Its findings overlap the ones above:
  - High: same as D2. Add input limits in the CLI as well.
  - Medium: same as D4/S5. Suggested fix: an O_EXCL `${lock}.break` file, and a token check on release.
  - Medium: same as S2.
  - Medium: same as S3. At minimum, state the limit in ADR 0003.
  - Low: same as D5, plus the github `toPost` doesn't filter pruned threads, so it posts them to a new issue.
- Fix order next session: S1, D2, S3, D3, D4/S5, S2, then the lows (S4, S6, D1, D5, D6, the `events.ts` comment). Re-run all four reviewers after.
- Watch out: in this repo's Bash tool, `\\n` inside a heredoc script was written as a real newline. Use Edit for code that holds escapes.

## Session 3 progress (2026-11-29)

- New saw task (complex/feature), accept:1-6 re-added. The task hit hard mode at once (781% of 600k, counted from earlier sessions), so this session stopped after the failing tests.
- Failing tests written, no source changed yet:
  - `cli/test/bus.test.ts` "S1: saw bus sync with --set of a guard key asks, and the CLI refuses it".
  - `cli/test/board.test.ts` "D2: addItem and updates refuse what validItem would reject, so no item vanishes".
- A failing `./bin/saw run test` has run, so the tdd guard should now allow source edits (run `./bin/saw task phase implement` first).
- S1 fix, drafted but held by the guard. In `cli/src/guard.ts`, before `DASHBOARD_API`:
  `const BUS_SYNC = /\b(saw|main\.ts)\b.*\bbus\s+sync\b/; const GUARD_SET = /--set[\s=]+["']?(safety|autonomy|features|bus)\./;` plus a `busSyncSetsGuardKey(full)` that splits on `[;|&\n]`. Return `ask` right after the `CONFIG_EDIT` check. In `bus-commands.ts` `bus("sync")`, refuse when argv has `--set` followed by a `safety.`/`autonomy.`/`features.`/`bus.` key.
- D2 plan: in `addItem` use `Object.hasOwn(KINDS, kind)` and run `validItem(item)` before the write. In `updateItem`, run `validItem(written)` and refuse it if it fails. Do the same `Object.hasOwn` check in `bus-commands.ts` `board add`.
- Watch out: "saw board CLI: add, list, show, claim, move and release" failed once in a targeted run here, before any source change. It's likely the D1 Windows EPERM flake, so check it on a rerun.
- Remaining order after these two: S3, D3, D4/S5, S2, then the lows. Then reviewers and close-out, as above.

## Review findings to fix

All four reviewers (code, security, scope, data) ran. Verdicts were pass or approve-with-comments, except data, which asked for changes.

Locks and storage:
1. **Stale-lock break** (`board.ts` `withLock`):
   - Today it breaks any lock older than 10s, by stat-then-unlink. That is a race, so two holders are possible after a crash.
   - Fix: treat a lock as stale only when its holder pid is dead (`process.kill(pid, 0)` gives ESRCH). Break it by renaming it to a unique name, then unlinking.
   - Also: load the process outside the lock in `moveItem`.
2. **Expired leases written on read:**
   - `listItems` writes expired leases back on a read. Compute the expiry in memory instead; `updateItem` already persists it on the next write.
   - Give `getItem` an optional `now`.
   - Adjust acceptance-2 in `board.test.ts`.
3. **Torn last line** (`transport-fs.ts` append): under the lock, write a `\n` first if the file doesn't end with one.
4. **`addItem` writes in place:** it uses a direct `wx` write. Write a temp file, then `linkSync` it to the final name.

Trust and identity:

5. **Git merge trusts the remote** (`transport-git.ts` `merge`):
   - Items: check every field.
   - Messages and acks: check their shape, drop any that hold a secret.
   - Drop remote `human` evidence that isn't already in the local copy. Set `trust: external` on remote `from: human` messages.
   - Document this in ADR 0003.
6. **Retention isn't convergent across peers:** add tombstones (`.saw/org/pruned.json`, part of the git tree, merged as a union). Merge and the github pull skip tombstoned threads.
7. **GitHub pull:**
   - Drop pulled acks, because any commenter could clear an inbox.
   - Check pulled messages' shape, including ts, type and thread. A missing ts crashes the inbox sort.
   - Rewrite `from` to `github:<from>`.
8. **`who()` spoofing** (`bus-commands.ts`):
   - Inside Claude Code (`CLAUDECODE` set) with no `SAW_ROLE`, act as `solo`, and `--as`/`--from` may only be `solo`.
   - In tests, clear `CLAUDECODE` in beforeEach and in the concurrency test's spawn env.
   - Make `msg ack --as human` owner-only.
9. **Self-asserted review gates:**
   - `review:<role>` evidence should count only when `by` is that role.
   - Ideally `check:<name>` evidence comes from `saw run` results. At minimum, document it.
10. **`bus.branch` may name an existing non-bus branch:** refuse a branch whose tip tree holds anything besides board/, threads/ and pruned.json.

Smaller items:

11. `--body-file` should accept only paths inside the project.
12. Add JWT and URL-with-embedded-credentials patterns for message bodies, in a list used only by the bus so `saw sanitize` doesn't change.
13. Note in the PR that leases live in `board.ts`, not `session-state.ts`.

## Then
1. Run the targeted tests: `bun run test cli/test/board.test.ts cli/test/bus.test.ts cli/test/bus-transport.test.ts cli/test/board-concurrency.test.ts`.
2. Re-run the four reviewers with `model: "opus"`; the guard requires it. Reviewers can only run tests through `bun run test <files>`.
3. Run one full `./bin/saw run test`.
4. Run `/security-review`.
5. Record accept:1-6 with notes (each test is named "acceptance N").
6. Run `./bin/saw task status` and `trail check`.
7. Stop and list what's ready to commit.

Not ours:
- `docs/decisions/0001-v2-org-kernel.md` has 2 memory-lint stale references, which predate this change.
- format, lint and typecheck have no configured commands (they're skipped by `verify.allow_unconfigured`).
