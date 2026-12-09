# ADR 0001: saw 2.0 is built on an org kernel with pluggable runners

- Status: **completed** (accepted by owner 2026-11-28; implemented on `release/v2.0.0` in `packages/org`, checked 2026-12-09). Locked: change it with a new ADR that amends or supersedes it.
- Date: 2026-11-12
- Supersedes: nothing. First recorded decision.

## Context

v1 is a single-agent workflow: one session, a tier, a playbook, and hooks that enforce routing, verification and safety. Autopilot and `saw split` add headless and parallel sessions, but agents do not hold roles, do not communicate, and stop at the PR.

The owner wants a team of agents that mirrors a real organisation across the whole lifecycle, including maintenance and business functions, that runs locally, in the cloud or self-hosted, reaches external systems through connectors, and is configured and managed in one click.

## Options considered

1. **Add an org layer on top of the v1 kernel.** Lowest risk. But tier and playbook stay the root concepts, so every team that is not a dev team has to pretend to be one.
2. **New org kernel, v1 as a compat layer.** Roles, teams, processes, board and bus become the root. Tier and playbook are re-expressed as one process. Higher regression risk on guard and verify.
3. **Full rewrite.** Loses the eval baseline and adoption data.

For the runtime: a long-running Agent SDK daemon, Claude Code native messaging only, or a file-backed protocol with runner adapters.

## Decision

Option 2, with a file-backed protocol and runner adapters.

- The kernel is deterministic TypeScript in `cli/src/org/`. It makes no model calls.
- Agents are role files. They communicate only through the bus.
- A runner adapter decides where a role executes. Six ship in 2.0.0: subagent, session, worktree, claude-cloud, github-actions, worker.
- guard, verify, autonomy and budgets are kept and extended with role identity. They are not rewritten.
- Connectors are MCP servers resolved from the registry, pinned in `deps.lock.toml`, granted per role.
- The UI is the existing dashboard server and pane, extended.
- Every behaviour is a config key. Guardrail keys only tighten from committed layers.

## Consequences

- Positive: one model covers a feature, a project and a business. Cloud, local and human participants are interchangeable. History is durable and auditable.
- Negative: a second vocabulary (role, team, process, item) sits beside tier and playbook until v1 terms are retired. The compat layer must be tested against the existing eval suite on every beta.
- Risk: guard regressions. Mitigation: identity is additive; with no role set, guard behaves exactly as v1, proven by the unchanged v1 test suite.
- Risk: runaway cost from many agents. Mitigation: budgets per role, team and business; a dispatcher concurrency cap; `saw org stop`.
- Risk: prompt injection through connector content reaching a privileged role. Mitigation: trust labels on messages and a human gate between external-read and outward-write.

## Not decided here

Bus transport for cloud sync, the pack trust model, and worker authentication. Each is an open question in its plan and gets its own ADR.

## Amendment 2026-11-28: automation-first overhaul (proposed)

Further decisions, from the [v1.0.4 audit](../plans/v2/AUDIT-v1.0.4.md):

| # | Decision | Choice |
|---|---|---|
| D10 | Defaults | `automation = "auto"`: features and hard modes on by default; any layer can opt in; committed layers only tighten |
| D11 | Kernels | global → org (= business) → project → local → feature (work-item overrides) |
| D12 | Reviews | Signed by reviewer subagents ([ADR 0002](0002-subagent-signed-reviews.md)); the guard on commit and push is the backstop |
| D13 | Branches | Conventional Branch v1.1 plus `plan/`, enforced by guard; base auto-detected |
| D14 | Autonomy | Commit and push to feature branches are automatic; asking before a PR is the default; merge, deploy and publish are never automatic |
| D15 | Orchestration | `saw org run`, dependency-ordered waves, `orchestrator.max_parallel = 3`; it reuses autopilot's queue, dependency and stacking code |
| D16 | PM | GitHub Issues + Projects by default, Linear through MCP as an option |
| D17 | CI | Generated from ADR stack facts, checked for drift; a repo is offered when none exists ([plan 12](../plans/v2/12-ci-repo-and-pr-reviewers.md)) |
| D18 | Scope cleanup | Personal features move to mods; overlapping toggles merge; split, review_session and the implementer agent are removed |

## Amendment 2026-11-28 (2): grilling decisions (owner accepted all recommendations)

| # | Decision | Choice |
|---|---|---|
| D19 | 2.0.0 scope | **The core loop only:** plans 00, 01–04 and 12. Plans 05–11 (connectors, console, cloud runners, ops, business, setup, migration) ship in 2.x. Plan 11's migration and eval parts needed for 2.0.0 move into 00 and 04 |
| D20 | Trivial tier | No planner, ADR or plan review. One code-reviewer pass with a security section, then automatic commit and push. The full pipeline starts at standard |
| D21 | Cost caps | Per-task caps by tier, plus a daily USD cap per project (`budgets.task.<tier>`, `budgets.daily_usd`). Hitting a cap ends the unit as `blocked` with one question to the owner. Defaults are set from a pilot run before rc |
| D22 | Reviewer model | Reviewers run on a different model tier from the implementer (`models.roles.reviewer`), to reduce self-confirmation |
| D23 | Native features | saw wraps Claude Code's native features (auto mode, worktrees, background subagents, agent teams, the official code-review plugin) and adds enforcement and records around them; it does not rebuild them |
| D24 | Success metrics | `saw eval --ab` v1 vs v2 on: owner prompts per merged PR, owner minutes per PR, defects caught before merge, USD per PR. 2.0.0 ships only if prompts and minutes go down and the defect catch rate doesn't |
| D25 | Solo repos | `repo.solo = true` (detected: one collaborator): the owner's approval counts, and the ruleset still requires a PR plus passing checks for agent pushes |
| D26 | Questions | A first-class **questions** stage (see the v2 README). Every stage batches its questions with a recommended answer each; long-running or multi-person questions go to a question sheet |

## Amendment 2026-11-28 (3): round 2 decisions

| # | Decision | Choice |
|---|---|---|
| D27 | Status | ADR 0001 (with its amendments) and ADR 0002 accepted |
| D28 | Model pairing (replaces the first D28) | By tier, set through `models.roles.implementer` and `models.roles.reviewer`. Trivial and standard: Sonnet implements, Opus reviews. Complex: Opus implements, Opus reviews in a fresh context. Critical: Opus implements, Opus reviews plus a Sonnet second opinion. The stronger model goes wherever mistakes cost most |
| D29 | Pilot | saw itself is the pilot repo for budget defaults (D21) and the v1-vs-v2 comparison (D24) |
| D30 | Question sheet | `docs/questions/QUESTIONS.md` in the repo by default; publishing a private page is opt-in |

## Amendment 2026-11-28 (4): lessons from the planning session (D31–D41)

| # | Decision | Choice |
|---|---|---|
| D31 | Freshness | **Always bring the local branch up to date before any work.** At task start, and before each audit, plan, implementation unit or review: `git fetch`, then fast-forward the current branch (and the base) when the tree is clean. Planning and audits read from `origin/<base>`. If a fast-forward isn't possible (diverged, or a dirty tree), the unit stops as `blocked` with one question. It never rebases or resets on its own |
| D32 | Trail/graft enforced | `features.trail = true` and hard by default. Code is located with trail first, and guard denies raw `grep`/`rg`/`cat`/`sed -n` on indexed source until a trail call has run in that task (non-code files are exempt). If `trail` isn't on PATH for the session, its subagents or headless runs, every prompt shows a warning with the exact fix (install command and PATH entry) until it is fixed; `saw doctor --fix` adds the PATH entry and runs `trail build` when the index is stale. Briefs to subagents and runners always carry "use trail first" plus the resolved trail path |
| D33 | Classifier precision | Questions, plan-mode prompts and pure conversation never open a task. A labelled prompt eval set (≥50 prompts) must pass before each beta |
| D34 | Nudge noise | Each nudge shows once per session. Recommendations need a higher relevance score and stay silent on questions. The trail warning (D32) is the exception and repeats |
| D35 | Decisions | `saw decide "<title>" --choice "…" [--supersedes Dn]` appends a numbered row to the right ADR and marks the superseded one |
| D36 | Citations | `docs.cite_sources = "ask"`: external projects aren't named in committed docs without the owner's approval |
| D37 | Line endings | The project template ships `.gitattributes` (`* text=auto eol=lf`) |
| D38 | CI triggers | Generated CI runs on pushes and on PRs into the base and `release/**` |
| D39 | Docs lane | Docs-only changes run a link check and a markdown lint. The security review is skipped only when no config, CI or code changed, and the report says so |
| D40 | Branch types in sync | `saw sync` writes `branch.types` into the global instructions fragment, so the guard and the instructions can't disagree |
| D41 | Context discipline | Large writing or research goes to subagents early. The orchestrator delegates before 70% context and hands off at 85% |

## Amendment 2026-11-29: every step learns from its failures (D42–D47)

Owner rule: on every step of the workflow, a failure is learned from and is prevented from happening again. Designed in [plan 13](../plans/v2/13-session-learning.md).

| # | Decision | Choice |
|---|---|---|
| D42 | In-session learning | Every failure signal and every owner correction goes into `.saw/mistakes.jsonl`. The first hit asks for a one-line session rule. A second hit on the same fingerprint in a session is denied, with the rule quoted. Rules survive compaction and resume |
| D43 | Corrections gate Stop | The Stop hook blocks while an owner correction or a plan rejection has no rule attached |
| D44 | Durable fix | At task close, rules become lessons routed most-enforceable first: test/lint > learned guard rule > hook > skill > AGENTS.md line > trail learning. Owner corrections promote at threshold 1. Learned guard rules live only in `workflow.local.toml` and only tighten. Committed changes follow `self_improve` |
| D45 | Recurrence check | A promoted lesson keeps its fingerprint. If the mistake recurs, the lesson is `regressed`, reopened and shown on the dashboard |
| D46 | Eval | `evals/regress-session-learning/` (a correction, then a repeat, expecting a deny) is part of the rc.1 gate |
| D47 | Step contract | Every process stage declares `on_fail` signals. `saw org lint` fails on a stage with no failure signal, so new stages are covered by default |
