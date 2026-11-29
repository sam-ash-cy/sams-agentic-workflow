# Plan 13 — Every step learns from its failures (2.0.0-beta.13)

**Goal:**
- When any step of the workflow fails, the session notices, records why, and changes how it works for the rest of that session.
- The same mistake can't happen twice in a session. A second attempt is denied, with the rule that forbids it quoted back.
- A lesson that matters beyond the session becomes the most enforceable fix that works (test, lint, guard rule, hook, skill edit), proposed or applied under `autonomy.actions.self_improve`.
- A promoted fix is watched. If the mistake comes back, the fix is marked `regressed` and reopened.

**Depends on:** 00 (hooks, signed reviews, gate). It adds `on_fail` to the stage schema in 01, and 04's stages use it. It can be built in parallel with 01–04 and must merge before rc.1. **Tier:** complex. It changes the guard and the Stop gate.

## Why
Today learning is slow and runs across tasks. `saw retro` (`cli/src/retro.ts`) only proposes a fix once a check has failed in `retro.repeat_threshold` tasks (default 2), and `cli/src/failures.ts` does the same for single tests. Nothing reacts inside a session. Owner corrections ("no, I said…", "stop doing that") are never captured. Nothing checks whether a promoted fix actually stopped the mistake. The signals already exist in `.saw/events.jsonl` (`logEvent`, `cli/src/events.ts`); this plan closes the loop on them.

## Core rule (owner, 2026-11-29)
**Every step of the workflow learns from its own failures.** This is part of the step contract, not one feature at the end. Each step declares what failure looks like, what it learns from it, how it stops a repeat inside the session, and how it makes the fix last. In v2 every process stage carries `on_fail` (below), and `saw org lint` / `saw doctor` fail on a stage that has no failure signal.

## Step × failure table

| Step | Failure signal | Learned as | In-session prevention | Durable prevention |
|---|---|---|---|---|
| Route / classify | `tier` event with `retier: true` or a reclassify; the owner overrides the tier | prompt → tier pair | The corrected tier is injected for similar prompts | Added to the classifier eval set (D33); phrases tuned |
| Task start / sync | Branch behind or dirty, fast-forward failed (D31), branch name denied | repo state + command | Pre-flight check before the next start | Test in `task start` |
| Locate code | Raw grep before trail denied (D32) | command fingerprint | Rule injected; the second hit is a hard deny | Guard rule (exists); counted per session |
| Plan / ADR / spec | arch-reviewer says revise or drop; the owner rejects the plan | rejection reason | The reason becomes a session rule that the revised plan must address, point by point | Skill or playbook edit; plan-template field |
| Implement | `tool.fail`, an edit outside the declared scope (scope-reviewer), an owner correction | fingerprint + correction text | Session rule; a repeat is denied | Lint, test or hook |
| Checks (`saw run`) | `check` fail; the same test failing again (`failures.ts`) | check or test id | Flagged on the first repeat in the session | Retro proposal plus `evals/regress-*` |
| Reviews | Signed findings, `review.refused`, an unsigned verdict | finding category | The category is injected into the next implement step | Lint or test for the category; a line in the reviewer checklist |
| Stop gate | `gate.block`, `task.unverified` | missing evidence | The missing evidence is named before the next Stop | A playbook step that produces it |
| Commit / push | Hook failure, `--no-verify` denied, attribution or branch-name denial | denial reason | Rule; a repeat is denied | Guard rule |
| PR / CI | CI failure (plan 12, fix cap 3), PR review comments | failing job + cause | The cause is injected into the CI-fix unit | A CI-side or local pre-push check |
| Handoff / compaction | A resumed session repeats a finished step or loses a decision | the lost fact | Session rules survive compaction and resume | A handoff template field |
| Owner correction (any step) | Correction detector on UserPromptSubmit | the owner's words | Rule, plus the Stop gate until it is addressed | Promoted at threshold 1 |

Each row is an acceptance criterion (see below).

## Design

### Mistake ledger
`.saw/mistakes.jsonl`, one line per mistake: `{id, session, task, step, kind, fingerprint, evidence, rule?, lesson?, at}`.
- **Sources:** the existing `logEvent` call sites (`guard.deny`, `tool.fail`, `gate.block`, `check` fail, `review.refused`, `review.result`, `review.signed` with findings, `task.unverified`, retiers), plus the two new detectors below. `logEvent` gains one branch: an event whose kind is in `learn.signals` is also written to the ledger. No call site has to change.
- **Fingerprint:** step + kind + normalised target (command with arguments stripped to the binary and flags, file path, check name or test name, finding category). Repeats are matched on the fingerprint.
- **Correction detector:** a deterministic phrase and regex list on UserPromptSubmit (`learn.phrases`). Defaults: "no,", "wrong", "I said", "I told you", "don't", "stop", "again", "why did you", "not what I asked", plus profanity directed at the agent. No model call, so the kernel rule holds. The previous assistant step is attached as evidence.
- **Plan rejection detector:** a rejected ExitPlanMode with feedback is logged as `plan.rejected`, with the owner's text as evidence.

### In-session fix (D42)
1. **First hit:** the hook injects `additionalContext`: "Mistake <id> (<step>/<kind>): <evidence>. Write a one-line rule: `saw learn add \"<rule>\" --from <id>`."
2. **Session rules** go to `.saw/session-rules.json`. They are re-injected on SessionStart (resume), in the PreCompact summary, and on every PreToolUse whose target matches a rule's fingerprint.
3. **Second hit** on the same fingerprint in a session: a hard PreToolUse deny that quotes the rule (`learn.repeat_action = "deny"`; `"warn"` downgrades it). This is the guarantee that a mistake doesn't happen again within the session.
4. Mistakes that aren't tool calls (a plan rejection, review findings, an owner correction) have no command to deny. Their rule is injected into the next step's brief, and the Stop gate checks it was addressed.

### Stop gate (D43)
The Stop hook blocks while any owner correction or plan rejection in this session's ledger has no rule attached (`learn.stop_gate = true`). It uses the same mechanism and message style as `gate.block`.

### Durable fix (D44)
At `saw task close`, each ledger entry that has a rule becomes a lesson and is routed down the retro-promote ladder, most enforceable first:
1. test or lint rule, with a fix message
2. learned guard rule, in `workflow.local.toml` under `[learned]`. It can only add `deny` or `warn` patterns: guardrails only tighten (cross-cutting rule 2)
3. hook
4. skill or playbook edit
5. one AGENTS.md line
6. a trail learning (`trail note`) for context that doesn't fit any of the above

Thresholds: owner corrections and plan rejections promote at `learn.correction_threshold` (default 1). Everything else keeps `retro.repeat_threshold`. Proposals reuse `retro()` (`cli/src/retro.ts`) through its `extra` candidates, the same way `failureCandidates` does today.

Autonomy: local-only lessons (session rules, `[learned]` in `workflow.local.toml`, personal trail notes) apply automatically under `automation = "auto"`. Anything committed (tests, hooks, skills, AGENTS.md, team learnings) follows `autonomy.actions.self_improve` (default `propose`) and is never committed without the owner's word. Learned rules are never written to the global layer.

### Recurrence check (D45)
Each promoted lesson keeps its fingerprint and its `promoted:` date. If a ledger entry with that fingerprint appears after the promotion, the proposal moves to `status: regressed`. The next SessionStart warns about it, and the dashboard's promotion_effect panel shows it as regressed. `saw learn status` lists open rules, lessons, promoted fixes and regressions.

### Step contract (D47)
Plan 01's stage schema gains `on_fail`:

```toml
[stages.build]
owner = "implementer"
gate = "check:test"
on_fail = { signals = ["check", "tool.fail", "review.result"], learn = true }
```

The kernel sends any failure of a stage, including a rework transition such as `verify → build`, to the ledger with that stage as `step`. New stages (operations, business packs, anything in 2.1+) are covered without new code. `saw org lint` fails on a stage with `learn = true` and no `signals`, and on a built-in stage without `on_fail`.

### Commands
- `saw learn add "<rule>" --from <id> [--scope session|lesson]`
- `saw learn list [--session] [--json]`
- `saw learn status` (rules, lessons, promoted, regressed)
- `saw learn promote <id>` (runs the ladder for one lesson; asks under `propose`)

## Config keys
| Key | Default | Meaning |
|---|---|---|
| `learn.enabled` | `true` | The ledger and in-session rules |
| `learn.signals` | the event kinds above | Which events become mistakes |
| `learn.detect_corrections` | `true` | The UserPromptSubmit correction detector |
| `learn.phrases` | built-in list | Extra correction phrases (layers append) |
| `learn.repeat_action` | `"deny"` | `deny` or `warn` on the second hit in a session |
| `learn.stop_gate` | `true` | Block Stop while a correction has no rule |
| `learn.correction_threshold` | `1` | Tasks before an owner correction is promoted |
| `learn.max_denies` | `3` | Denies on one rule before the unit escalates as `blocked` |

Each key gets a `cli/src/defaults.ts` entry, a schema entry and a `docs/FEATURES.md` row (cross-cutting rule 1).

## Touch points (verify with trail first)
`cli/src/events.ts` (`logEvent` → ledger), `cli/src/retro.ts` (extra candidates, `regressed` status), `cli/src/failures.ts`, `cli/src/main.ts` (prompt, PreToolUse guard, Stop, PreCompact, SessionStart, `task close`), `cli/src/guard*.ts` (`[learned]` rules), `cli/src/defaults.ts`, the schema, the dashboard promotion_effect panel, `skills/retro-promote/SKILL.md` (ladder and thresholds), `skills/router` (session rules in the brief), `prompts/handoff.md`, `docs/FEATURES.md`, `docs/COMMANDS.md`.
New: `cli/src/learn.ts`, `cli/test/learn.test.ts`, `evals/regress-session-learning/`.

## Steps (failing test first)
1. Ledger and fingerprint: `logEvent` writes ledger lines for `learn.signals`; fingerprint normalisation tests.
2. Correction and plan-rejection detectors, with a labelled prompt set (reuse the D33 set and add corrections).
3. `saw learn add|list|status`; session rules re-injected on SessionStart, PreCompact and matching PreToolUse.
4. Second-hit deny in the guard; `learn.repeat_action`.
5. Stop gate for corrections with no rule.
6. Task close → lessons → retro ladder; `[learned]` rules in `workflow.local.toml`, tighten-only.
7. Recurrence check and `regressed` status; dashboard panel.
8. `on_fail` in the stage schema and `saw org lint` (after 01 merges; until then the built-in v1 steps are wired directly).
9. The eval and the docs rows.

## Acceptance criteria
- **One fixture per table row:** it reproduces that step's failure, then asserts (a) a ledger entry with the right `step` and fingerprint, (b) the rule is injected on the next matching action, (c) the second attempt in the session is denied (or warned under `warn`), and (d) at task close a lesson is proposed at the right rung of the ladder.
- An owner correction blocks Stop until `saw learn add` attaches a rule.
- Session rules survive `/compact` and `saw resume` (asserted from the injected context).
- A `[learned]` rule can't loosen anything: a learned `allow` is rejected at parse time.
- A promoted lesson whose fingerprint recurs is `regressed` and shows on the dashboard.
- `evals/regress-session-learning/` (a correction, then a repeat attempt, expecting a deny) passes and is part of the rc.1 gate.
- The correction detector's false-positive rate on the labelled prompt set is under 5%.
- With `learn.enabled = false`, the v1 suite and evals are unchanged.

## Threats
- **A hostile repo plants rules.** `[learned]` is read only from `workflow.local.toml` and is tighten-only, so a committed file can't add one.
- **Ledger poisoning through prompts or tool output.** Evidence is stored as data and quoted as data in injected context, never as an instruction. Rules come only from `saw learn add`, run by the session.
- **Deny loops.** A rule that blocks the only way forward escalates as `blocked` with one question after `learn.max_denies` (default 3) instead of looping.

## Pause conditions
- The correction detector's false-positive rate is over 5% on the labelled set: ask before shipping it on by default.
- Any lesson would need a global-layer write: ask (default no).
