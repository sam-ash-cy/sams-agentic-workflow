# ADR 0006: One task lifecycle, run by skills and buttons, built on Claude Code's own features

- Status: **accepted** (owner, 2026-12-13, after plan 15 stage 1 merged in #121; it moves to `completed` once stages 2 to 7 of [plan 15](../plans/v2/15-lifecycle-and-buttons.md) have landed)
- Date: 2026-12-09
- Amends: [ADR 0002](0002-subagent-signed-reviews.md)
- Related: [ADR 0002](0002-subagent-signed-reviews.md), [ADR 0005](0005-core-lifecycle-org-module.md), [plan 00](../plans/v2/00-automation-baseline.md), [plan 12](../plans/v2/12-ci-repo-and-pr-reviewers.md)

## Context

2.0.0-beta.4 ships roughly 60 CLI commands, 5 skills, 9 agents, 12 hooks, 10 mods and about 150 settings. Several of them do the same job in different ways: `saw split`, `saw autopilot`, `saw plan`, `review_session`, the implementer agent, and the org dispatcher. None of them joins the stages into one path.

Under the `auto` preset most enforcement is hard. As a result, new users get blocked on day one, and some blockers can only be cleared from an external terminal. Reviewers are never started automatically. No setting covers draft versus ready PRs or auto-fix.

Parts of saw also re-implement what Claude Code already does: plan approval, worktrees, session messaging, and the PR fix loop.

## Decision

- **One lifecycle for every task:**
  1. register
  2. plan and orchestrate (standard tier and up, or on request)
  3. implement
  4. review
  5. checks
  6. PR

  In a batch, steps 3 to 6 repeat for each unit. Reviews run only on the unit's own worktree diff, and checks run only after the reviews pass.
- **Every stage has a skill, a CLI command and a button, all on one code path.**
  - The skills are `/register-task`, `/planner-and-orchestrator`, `/implementor`, `/start-review-process`, `/setup-global`, `/setup-project`, `/docs-setup-or-review`, `/clean-up-project` and `/setup-tests-and-workflows`.
  - Each skill is a thin wrapper over a `saw` command.
  - Each `prompt-band` button fills the matching slash command.
- **Native first.** Where Claude Code has a feature, saw uses it and adds only the gate and the evidence. It never builds its own copy. In practice:
  - plan mode and `ExitPlanMode` for plan approval;
  - `AskUserQuestion` for question sheets;
  - `Agent` with worktree isolation for subagent implementors;
  - app sessions and `SendMessage` for session implementors;
  - native permission rules as a first layer, with the guard still the real check where a rule can be dodged;
  - the app's Auto-fix or a user-typed `/steward` for PR fixes. Fix pushes still pass the guard and need fresh signed reviews.

  Hooks deny the custom path and name the native tool. Where a native tool exists only in the desktop app, the skill uses the CLI fallback.
- **The orchestrator holds state only.** `.saw/batch/<id>.json` records units, worktrees, branches and the review, check and PR status. Each unit is claimed as its own saw task on a convention-named branch. Messages travel natively. The hooks enforce the shape of subagent reports, while session reports are advisory. For both, the real gate is the commit, push and PR guard. Reviews are started by the model, since hooks can't start subagents (ADR 0002), and a batch gets one integration review on its combined diff. Core does not use the org bus. The org stays a separate opt-in module (ADR 0005).
- **Fewer parts.**
  - Removed: `review_session`, `saw split`, `saw autopilot` and the `[sessions]` handoff gate.
  - Folded into the new skills: `saw plan`, `saw start`, `saw roadmap` and `saw next`.
  - Reworked: the implementer agent becomes the `/implementor` subagent.
  - Folded into the core guard: four mods (guardrail-hook, pre-pr-gate, context-guard and secrets-redactor).
  - Dropped: three mods (trail-nudge, context-saver and render).
  - Installed by default: `prompt-band`, `dashboard-pane` and `workflow-pane`.
  - The `engineering` plugin dependency is removed, and its playbook skills move to mattpocock-skills or to saw.
- **Softer defaults.** The `auto` preset itself changes, so existing users get the new defaults too. It keeps the automatic flow, but only these are hard: verify-before-PR, signed reviews, the safety rules, a per-batch budget, and context saving. At 90% context the work holds until the user runs `/compact` or `/clear`. Routing, TDD, Trail, style and per-task tokens only nudge.
- **The user can override everything, and the agent can loosen nothing.**
  - Every deny names its setting and the user's override.
  - Waive, reopen, stop-reviews and adopt run from the app as `saw task …` commands. The guard answers each with a native `ask`, so the user approves it in Claude Code's own permission prompt.
  - No override reads prompt text. An agent can forge a prompt (`claude -p`, `start_session`, `SendMessage`), and a `!` prefix goes to bash mode. The guard denies any tool input that carries an override command.
  - A committed `workflow.toml` still only tightens settings, and every new key has an explicit strict-to-loose order.

## Consequences

- **Positive:**
  - One path to learn, with every stage one click or one command away.
  - Less code to maintain, with each kept part testing one thing.
  - Native features keep working as Claude Code improves.
- **Negative:**
  - This is a breaking change for anyone using the removed commands or settings. `saw migrate` must rewrite every removed key, not just name it.
  - Session implementors depend on the desktop app. In the CLI they fall back to subagents.
- **Risk:** a permission mode auto-approves the native `ask`. Mitigation: a stage 1 test runs it in every mode. Any mode that passes it through without the user falls back to the TTY path.
- **Risk:** the folded mods lose behaviour in the move. Mitigation: a parity test for each folded behaviour, plus a fresh-bootstrap test asserting that no default setting blocks a first task.
