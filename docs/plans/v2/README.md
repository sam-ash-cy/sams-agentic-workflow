# saw 2.0.0 — the workflow as an organisation

Status: **accepted (owner, 2026-11-28).** Implementation starts with plan 00. Branch: `release/v2.0.0`.

## Goal

Anyone can configure saw once, then point a team of agents at whatever they are building: a business, a project, or a single feature. Agents hold roles, talk to each other through a durable bus, and carry work through the whole lifecycle, including after release. Everything is a setting. Everything is one command or one click. Every agent stays inside the guard.

## Decisions taken (owner, 2026-11-12)

| # | Decision | Choice |
|---|---|---|
| D1 | Relationship to v1 | New org kernel. v1 tiers and playbooks become a compat layer on top of it |
| D2 | Agent runtime | One protocol, pluggable runners |
| D3 | Roles in 2.0.0 | Full business: dev, ops and business teams |
| D4 | Autonomy | Gated by default, configurable per person, role and action |
| D5 | Offline execution | Claude Code cloud + GitHub Actions by default; self-hosted worker available. Chosen per role |
| D6 | Connectors | MCP registry, pinned, granted per role. No custom connector format |
| D7 | UI | Grow the existing dashboard into an Org Console (pane and browser) |
| D8 | Delivery | Staged betas on this branch, eval-gated |
| D9 | Principle | Everything is configurable; guardrails only tighten from committed files |

Recorded in [ADR 0001](../../decisions/0001-v2-org-kernel.md).

## Architecture

```
            ┌──────────────────────── Org Console (pane / browser) ───────────────────────┐
            │  org chart · agent editor · board · feed · approvals · connectors · costs   │
            └───────────────────────────────┬─────────────────────────────────────────────┘
                                            │ every action is a `saw` command
┌───────────────────────────────────────────▼─────────────────────────────────────────────┐
│ ORG KERNEL (deterministic, no model calls)                                              │
│  Scopes     global → business → project → unit        (config layers, same rules as v1) │
│  Roles      who an agent is: duties, model, runner, grants, autonomy, budget            │
│  Teams      a set of roles plus a process                                               │
│  Process    a state machine of stages; each has an owner role, artifacts and a gate     │
│  Board      work items: goal → epic → item, with state, owner, evidence                 │
│  Bus        append-only threads: request, reply, handoff, decision, review, escalation  │
│  Dispatcher `saw org tick`: reads board + inboxes, picks runnable work, calls a runner  │
└───────┬──────────────────────────┬──────────────────────────┬───────────────────────────┘
        │ enforcement              │ execution                │ reach
┌───────▼────────┐   ┌─────────────▼─────────────┐   ┌────────▼─────────┐
│ guard · verify │   │ Runners                   │   │ Connectors (MCP) │
│ autonomy       │   │ subagent · session ·      │   │ registry search  │
│ budgets        │   │ worktree · claude-cloud · │   │ pinned in lock   │
│ (v1, extended  │   │ github-actions · worker   │   │ per-role grants  │
│ with identity) │   │                           │   │                  │
└────────────────┘   └───────────────────────────┘   └──────────────────┘
```

### Why this shape

- **The kernel never calls a model.** Who works next is a rule over board state, not a judgement. That keeps it testable with `bun run test`, cheap, and auditable. Models only run inside a runner, as a role.
- **Agents do not talk directly.** They post to the bus and read their inbox. A cloud agent, a local subagent and a human in the console are indistinguishable to each other. History is durable, so a session can die and the next one resumes.
- **v1 survives as a process.** `tier` selects which stages and gates of the SDLC process apply. `saw task start` becomes "open a work item with a one-role team". Existing repos keep working.
- **Identity is the new enforcement input.** v1 guard asks "is this action allowed here?". v2 guard asks "is this action allowed here, for this role?".

### Mapping to patterns in [500-AI-Agents-Projects](https://github.com/ashishpatel26/500-AI-Agents-Projects)

That list is a catalogue of use cases built on CrewAI, AutoGen, LangGraph and Agno. We take the patterns and the use-case coverage, not the code.

| Their pattern | saw 2.0 |
|---|---|
| CrewAI role + goal + task | Role file + work item |
| LangGraph state graph | Process (stages, transitions, gates) |
| AutoGen group chat | Bus threads |
| Industry use cases (support, finance, marketing, HR, ...) | Team packs (plan 09), each use case a role or a process template |

Check that repo's licence before copying any text; role files are written fresh.

## Roadmap

Each plan lands as one beta. A beta is usable on its own and must not lower the `saw eval --ab` pass rate.

| Beta | Plan | Delivers | Needs |
|---|---|---|---|
| beta.1 | [01 Org kernel](01-org-kernel.md) | Scopes, role/team/process schema, identity in guard, v1 compat | — |
| beta.2 | [02 Bus and board](02-bus-and-board.md) | Messages, threads, work items, transports | 01 |
| beta.3 | [03 Dispatcher and local runners](03-dispatcher-and-runners.md) | `saw org tick/run`, subagent, session, worktree runners | 02 |
| beta.4 | [04 Dev team and SDLC](04-dev-team-sdlc.md) | Engineering roles and the lifecycle process | 03 |
| beta.5 | [05 Connectors](05-connectors.md) | `saw connect`, registry, grants, lock | 01 |
| beta.6 | [06 Org Console](06-org-console.md) | UI for all of the above | 02, 05 |
| beta.7 | [07 Cloud and self-hosted](07-cloud-and-selfhosted.md) | claude-cloud, github-actions, worker runners | 03 |
| beta.8 | [08 Operations](08-operations.md) | After-release: triage, deps, incidents, SRE | 04, 05, 07 |
| beta.9 | [09 Business](09-business.md) | Business scope, business teams, pack format | 04, 05 |
| beta.10 | [10 One-click setup](10-setup-and-customisation.md) | `saw setup`, presets, role builder, gallery | 06, 09 |
| rc.1 | [11 Migration and release](11-migration-evals-release.md) | `saw migrate`, org evals, docs, hardening, 2.0.0 | all |

05 can run in parallel with 02–04. 06 can start once 02 lands.

## How an implementing agent uses these plans

1. Read this file and ADR 0001, then the one plan you are assigned. Do not start a plan whose "Depends on" has not merged.
2. Open a saw task: `saw task start --tier <plan tier> --playbook foundation --unit phase --unit-id v2-<nn>-<name>`.
3. **Verify the touch points first.** Each plan lists v1 files it probably changes, taken from file names, not from reading them. Confirm with graft/Trail and correct the plan if wrong.
4. Stop on any open question marked as a pause condition and ask the owner.
5. Work the plan's steps in order. Each step is: write the failing test → make it pass → `saw run test`.
6. Finish when every acceptance criterion has recorded evidence. Run code and security review. Open a draft PR into `release/v2.0.0`.
7. Update `docs/FEATURES.md`, `docs/COMMANDS.md` and the schema for every new key and command.
8. After merge, the owner cuts the beta with `saw release`.

Tests run with `bun run test` from the repo root. Never `bun test` inside `cli/`, never `bunx tsc`.

## Cross-cutting rules for every plan

- **Config first.** A feature without a key in `cli/src/defaults.ts`, a schema entry and a row in `docs/FEATURES.md` is not done.
- **Guardrails only tighten.** No role file, pack or connector from a cloned repo may loosen `[safety]` or `[autonomy]` on someone's machine.
- **Untrusted by default.** Bus messages that originate outside the org (connector events, issue text, web content) carry `trust = "external"`. Roles treat them as data. A role that reads external content and holds a write-capable outward connector needs a human gate between the two.
- **Outward actions gate on a human** unless the owner has explicitly raised that role's autonomy: send, publish, spend, merge, deploy, delete.
- **No secrets in files.** Connectors read credentials from the environment.
- **Bun only.** No new runtime dependency without asking.
- **v1 must keep passing.** With `org.enabled = false`, and with it on and no role set, the v1 suite and evals are unchanged.

## Amendment 2026-11-28: automation first

The [v1.0.4 audit](AUDIT-v1.0.4.md) scored saw 3/10, because most behaviour is advisory. Two new plans land around the original ones, and ADR 0001 gains D10–D18.

| Beta | Plan | Delivers |
|---|---|---|
| beta.1 | [00 Automation baseline](00-automation-baseline.md) | Auto profile, the prompt opens a task, signed subagent reviews, branch rules, auto commit and push, gitignore, feature cleanup |
| beta.2–beta.11 | 01–10 | As in the table above, shifted by one |
| beta.12 | [12 CI, repo setup, PR reviewers](12-ci-repo-and-pr-reviewers.md) | CI from the architecture, repo creation offered, optional free PR reviewers. Can start after 04 |
| rc.1 | 11 | As above |

Changes to existing plans, to apply when each plan's task starts:
- **01:** add the `feature` layer under `local` and the `org` alias for `business`. Branch rules now live in plan 00.
- **02:** the board syncs to a PM adapter: GitHub Issues (Epic issue type, sub-issues, `--blocked-by`, needs gh ≥ 2.94) plus a Project; Linear through MCP. Status is posted on every stage change.
- **03:** `saw org run` launches `claude -p -w <unit> --permission-mode auto --allowedTools … --permission-prompts none --max-turns --max-budget-usd --output-format json` (never `--bare`). Waves come from dependency fields; units that share files, contracts or tables go in different waves; the cap defaults to 3. It replaces `saw split` and autopilot and reuses their queue code. Desktop users get one Start per batch.
- **04:** a background planner works in its own worktree. It writes a MADR 4 ADR for hard-to-reverse or cross-cutting decisions and a feature spec otherwise, plus a done contract. `arch-reviewer` decides worth doing, revise or drop. On a new project an architecture interview runs automatically and writes the stack facts plan 12 reads. In-session reviewers are chosen by risk.
- **05:** the Linear backend for the PM adapter.
- **10:** `saw setup` runs the architecture interview, the repo offer and `saw ci apply`.
- **11:** an eval proves reviews and commits happen with no user prompt; `saw migrate` rewrites removed and merged keys.

### Conflicts resolved by this amendment (later rules win)

| Existing text | Now |
|---|---|
| ADR 0001 D4 "gated by default"; plan 10 `gated` as the default answer | Superseded by D10/D14: the default is `automation = "auto"` (plan 10's `trusted`). Outward actions (PR, merge, deploy, publish, send, spend, delete) still ask |
| Plan 03 "autopilot becomes a thin preset" | Autopilot's launch, queue, dependency and stacking code moves into the dispatcher and runners. The `saw autopilot` command and the `autopilot.*` keys are removed, and `saw migrate` maps them to `saw org run` and `orchestrator.*` |
| Plan 03 / autopilot stacking on a dependency's branch | The owner's rule is to always branch from the base. `orchestrator.stack = false` by default: a dependent unit waits for its dependency's wave to merge. Stacking is opt-in |
| Plan 04 `implementer` "existing agent, now a role" | The `agents/implementer.md` subagent is removed. `implementer` stays a role, run by the `worktree` session runner |
| Plan 07 remote runners open a draft PR | Remote runners push the branch and post a `handoff`. The PR is opened only after the owner says yes, so unattended runs queue the PR request for the orchestrator to ask about |
| Plan 07 `[cloud] max_parallel` | Defaults to `orchestrator.max_parallel` (3); set it only to differ |
| Plan 01 layers `default → global → business → project → local` | Add `feature` (work-item overrides) after `local`; `org` is an alias for `business` |
| Existing `saw profile` presets (`profiles.ts`) | Kept. The new key is `automation`, not `profile`, so the two don't clash |
| Every action "pinned to a SHA", in plan 12 and in the current `saw.yml` | Unchanged |

### Gaps filled
- **Simplified skills (plan 00):** reviewers share one `review` skill with code and security sections (the OWASP 2025 checklist plus the Cloudflare-style audit steps). The router keeps one skill. `task_skills`, `docs_step` and `grilling` become pipeline stages. Other skills move to mods with their features.
- **Reviews at every stage:** plan (arch-reviewer), ADR or spec (arch-reviewer checks it against the done contract), unit (code, security, scope, data), batch (integration), CI (plan 12), and optional external PR reviewers (plan 12).
- **Questions:** each stage batches its open questions into one ask. Headless units end as `blocked` and the orchestrator asks once.

### Existing v1 docs these changes affect (checked on origin/main, 2026-11-28)
None of them conflicts with the v2 plans, because they describe v1 behaviour. Each beta updates the ones it touches (cross-cutting rule 7):
- `README.md`, `docs/STARTUP.md`: default behaviour (auto), setup flow, the repo offer → plans 00, 10 and 12.
- `docs/FEATURES.md`, `docs/COMMANDS.md`: the `automation`, `branch.*`, `orchestrator.*`, `ci.*`, `pm.*` and `reviewers.*` keys; removed `split`, `autopilot` and `review_session`; merged toggles → plans 00, 03 and 12.
- `skills/router`, `skills/saw-settings`, `skills/workflow-setup`: task opens automatically, new keys, setup steps → plans 00 and 10.
- `agents/implementer.md`: removed in plan 03. `skills/about-me` and `templates/about-me.md` move to a mod in plan 00.
- `docs/plans/config-matrix-report.md`: a v1 test record. Re-run it at rc.1 against the v2 keys; leave it as it is until then.

## Amendment 2026-11-28 (2): grilling decisions D19–D26

**2.0.0 = the core loop:** betas 00 → 01 → 02 → 03 → 04 → 12, plus 13 (session learning, from 2026-11-29), then rc.1. Plans 05–11 become 2.1+ (05 connectors is still the Linear path, so Linear is 2.1). Pulled forward into 2.0.0: `saw migrate` for removed and merged keys (into 00) and the "reviews and commits with no prompt" eval (into 04).

**Trivial tier (00/04):** no plan, ADR or arch review. One code-reviewer pass with a security section, then commit and push.

**Budgets (00):** `budgets.task.trivial|standard|complex|critical` and `budgets.daily_usd`, passed to runners as `--max-budget-usd` and `--max-turns`. Hitting a cap ends the unit as `blocked` with one question.

**Reviewer model (00):** models are paired by tier, per D28: trivial and standard use Sonnet to implement and Opus to review; complex uses Opus for both, the review in a fresh context; critical adds a Sonnet second opinion.

**Wrap native features (03/04):** the dispatcher uses `claude -p -w`, background subagents and auto mode. The code-review reviewer may delegate to the official code-review plugin when it is installed. saw adds selection, signing and gates.

**Metrics (04 eval):** v1 vs v2 on owner prompts per merged PR, owner minutes per PR, defects caught before merge, and USD per PR. The release gate needs prompts and minutes to go down and defects caught not to fall.

**Solo repos (12):** `repo.solo` is detected when there is one collaborator. The owner's own approval satisfies the ruleset, and the PR plus required checks are still enforced.

### Questions stage (D26)
- **Format:** every stage ends its asking in one batch. Each question is numbered, carries a recommended answer, and is grouped as a design tree (the grilling skill's rounds: ask only questions whose prerequisites are settled). In a live session it is one AskUserQuestion with the recommendation first. Headless, it is written to `handoff.json`, the unit ends as `blocked`, and the orchestrator asks once.
- **Architecture interview (new projects, 04/10):** grilling rounds whose answers write the project's first ADRs and the `stack:` facts that plan 12 reads.
- **Question sheet:** questions that need other people or more time go to `docs/questions/QUESTIONS.md`. It can optionally be published as a private page where named people answer, and the answers sync back on a `docs/` branch. Open questions block only the stages that depend on them.
- **Pause conditions:** each plan's pause conditions are asked through this stage, never guessed.

### Patterns adopted from a reference ticket-to-PR workflow (ideas only, no code copied)

| Idea | Where |
|---|---|
| Read-only reviewers given the diff and plan | 00, ADR 0002 |
| Reviewers picked from facts (always / if migrations or auth / if ported), and the report says which were skipped and why | 00 |
| `scope-reviewer` (diff vs declared scope; "do not touch" violations first) and `data-reviewer` | 00 |
| `port-reviewer` when the spec names a source repo: each file marked verbatim, reworked or dropped | 00 (conditional reviewer) |
| Plan as a contract: scope, blast radius, acceptance checks, risk flags, test strategy, docs to update, "ADR needed?" | the spec / done contract in 04 |
| Waves split by shared files, contracts, tables or types | 03 |
| Agent-readiness score per issue, plus a stale-description check (ticket vs code) before dispatch | 04 planner |
| Out-of-scope findings logged under `NOTICES`, never fixed silently | 04 implementer |
| CI fix cap of 3, with test-weakening shortcuts banned | 12 |
| Every report covers each section explicitly ("No ADR", "NOTICES: none") | 04, 12 |
| Hook-enforced "agents never approve or merge PRs" | 00 guard (merge `never`) |
| Question sheet for stakeholder answers | Questions stage above |

## Amendment 2026-11-28 (4): D31–D41

| Decision | Lands in |
|---|---|
| D31 always up to date (fetch and fast-forward before every task, unit, audit and review; never rebase or reset automatically) | 00 (task start and the guard), 03 (each runner unit) |
| D32 trail enforced, plus a repeated PATH warning and fix | 00 |
| D33 classifier precision and eval set, D34 nudge noise | 00 |
| D35 `saw decide`, D36 citations | 04 |
| D37 `.gitattributes`, D39 docs lane, D40 branch types in sync | 00 |
| D38 CI on `release/**` | 12 |
| D41 context discipline | 03 |

Plan 00 acceptance additions:
- Starting a task on a branch that is behind fast-forwards it first.
- A raw `grep` on source before any trail call is denied.
- With trail off PATH, every prompt shows the fix.
- Asking a question opens no task.

## Amendment 2026-11-29: every step learns from its failures (D42–D47)

| Beta | Plan | Delivers |
|---|---|---|
| beta.13 | [13 Session learning](13-session-learning.md) | A mistake ledger fed by every step's failure signals and by owner corrections; a session rule after the first hit and a deny on the second; corrections gate Stop; lessons promoted down the enforcement ladder; a regression check on promoted fixes; `on_fail` on every process stage |

- Part of the 2.0.0 core loop. It depends on 00 only, can be built in parallel with 01–04, and must merge before rc.1.
- **01:** the stage schema gains `on_fail = { signals, learn }`, and `saw org lint` fails on a stage with no failure signal.
- **04:** each `sdlc` stage declares its failure signals. Rework transitions (`verify → build`, `review → build`) are logged as mistakes for the stage that is sent back.
- **11:** the `regress-session-learning` eval joins the 2.0.0 exit criteria.
