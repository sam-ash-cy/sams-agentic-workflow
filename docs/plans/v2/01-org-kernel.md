# Plan 01 — Org kernel (2.0.0-beta.2)

**Goal:** the data model and enforcement base everything else stands on. No agents run yet.
**Depends on:** nothing. **Tier:** critical (touches guard and autonomy).

## Design

### Scopes and config layers

`default → global → business → project → local`. `business` is new: `~/.saw/businesses/<id>/business.toml`, listing member projects. A project names its business with `org.business = "<id>"`. Same merge and tighten-only rules as v1.

### Role file

`roles/<id>.md` in a project, a business, `~/.saw/roles/`, or a pack. Nearest scope wins by id.

```markdown
---
id: qa-engineer
title: QA Engineer
team: engineering
reports_to: tech-lead
model: sonnet            # or a [models.roles] key
effort: medium
runner: session          # subagent | session | worktree | claude-cloud | github-actions | worker
subscribes: [handoff.implemented, review.requested]
produces: [test-plan, test-report]
consumes: [acceptance-criteria, diff]
connectors: { linear: [read], playwright: [all] }
paths: { write: ["tests/**", "docs/test-plans/**"], read: ["**"] }
autonomy: { commit: propose, push: ask, send_message: ask }
budget: { tokens_per_item: 150000, usd_per_day: 5 }
---
Duties, standards and handoff rules, in prose.
```

### Team and process

`teams/<id>.toml`: member roles, lead, process id. `processes/<id>.toml`: stages, each with `owner`, `requires` (artifacts), `gate` (`check:<name>`, `review:<role>`, `human`, `none`), and `next`. Transitions are data; the kernel validates the graph (reachable, no orphan stage, every owner exists).

```toml
# processes/sdlc.toml
id = "sdlc"
[stages.build]
owner = "implementer"
requires = ["plan"]
produces = ["diff", "tests"]
gate = "check:test"
next = ["verify"]
tiers = ["trivial", "standard", "complex", "critical"]
on_fail = { signals = ["check", "tool.fail", "review.result"], learn = true }
```

`on_fail` (amendment 2026-11-29, D47): the event kinds that count as this stage failing. The kernel sends them to the mistake ledger with the stage as `step` ([plan 13](13-session-learning.md)). The validator rejects a stage with `learn = true` and no `signals`, and a built-in stage with no `on_fail`.

### Identity in guard

Runners set `SAW_ROLE` and `SAW_ITEM`. Guard resolves the role and intersects its grants with `[safety]` and `[autonomy]`. Intersection only: a role can never exceed the layer config. With `SAW_ROLE` unset, behaviour is v1 exactly.

### v1 compat

A built-in process `sdlc-v1` reproduces today's tier paths. `saw task start --tier t --playbook p` opens a work item on it with a built-in `solo` role. v1 commands, hooks and settings keep working.

## Expected touch points

New: `cli/src/org/{scope,role,team,process,identity,schemas,commands}.ts`, `schema/role.schema.json`, `schema/team.schema.json`, `schema/process.schema.json`, `templates/org/processes/sdlc-v1.toml`, `templates/org/roles/solo.md`.
Changed: `config.ts`, `defaults.ts`, `guard.ts`, `task.ts`, `main.ts`, `schema/workflow.schema.json`.
Not changed, as built: `schema.ts`, `model-guard.ts` and `lint.ts`. The role schemas live in `org/schemas.ts`, a role's `model` isn't enforced by the model guard yet, and `saw org lint` replaces a `lint.ts` hook.

Step 5, as built: a task records `process`, `role` and `team` on its work item. The process doesn't drive the tier paths yet; that's left to a later plan.

## Steps (failing test first for each)

1. Schema and parser for role, team, process. Reject unknown keys.
2. Scope resolver and the `business` config layer. `saw explain` shows the new layer.
3. Process graph validator. `saw org lint`.
4. Identity resolution and grant intersection in guard.
5. `sdlc-v1` process and the `solo` role; route `saw task` through them.
6. Commands: `saw role list|show|new`, `saw team list|show`, `saw process show`, `saw org lint`.
7. Config keys: `[org] enabled, business, default_team, default_process`. Docs rows.

## Testing

- Unit: parser accept/reject tables; layer merge with the business layer; grant intersection as a truth table (role level × layer level → effective level).
- Property: for random role grants and layer configs, effective permission is never looser than the layer.
- Regression: the whole v1 suite, run twice (`org.enabled` false, then true with no role).
- Fixture: a hostile cloned repo whose role file asks for more than the user's layers allow.

## Acceptance criteria

- The full v1 test suite passes unchanged with `org.enabled = false` and with it `true` and no role set.
- A role granting `push: auto` under a project with `autonomy.actions.push = "ask"` resolves to `ask`.
- A role file from a cloned repo cannot widen `paths.write` beyond `[safety]` deny rules.
- `saw org lint` fails on a process with an unreachable stage, an unknown owner, or a cycle with no gate.
- `saw eval --ab` pass rate is not lower than v1.0.4.

## Open questions (pause conditions)

- ~~Frontmatter format.~~ Decided 2026-11-29: YAML, so a role file is also a valid Claude Code agent file.
- ~~YAML parser.~~ Bun 1.3 ships `Bun.YAML.parse`; no new dependency.
- ~~Threat model and rollback plan.~~ Below.
- ~~Shell writes under a role with restricted `paths.write`.~~ Decided 2026-11-29 (owner): they ask, not deny.

## Threat model

The attacker is a cloned repository: its `workflow.toml`, `roles/`, `teams/` and `processes/` are untrusted. Your own layers (`~/.saw/`, `workflow.local.toml`) are trusted.

| # | Threat | Mitigation | Test |
|---|---|---|---|
| T1 | A project role grants more than the layers (`push: auto` under `push = "ask"`). | Guard runs on `effective = strictest(layer, role)` per action. A role level can never loosen. | Truth table plus a property test over random levels. |
| T2 | A project role shadows your `~/.saw/roles/<id>.md` with looser grants. | Every scope's file for the id is intersected; the nearest one supplies prose and model only. | Shadowing fixture. |
| T3 | `paths.write` escapes the project (`../**`, `/etc/**`, `~/.claude/**`) or covers guarded files. | Globs that leave the project are dropped with a lint warning. The v1 edit guard (settings files ask, `edit_global`) and `safety.deny` run before the role check and still apply. | Hostile-repo fixture. |
| T4 | `org.business` in a cloned `workflow.toml` picks one of your looser business layers. | The business layer applies only when its `business.toml` lists this project's path in `projects`. Ids must match `^[a-z][a-z0-9-]{0,63}$`. | Membership test. |
| T5 | The agent sets or clears `SAW_ROLE` to change its grants. | The guard reads the hook process's environment, not the command's. A role can only tighten, so clearing it never widens past the layers. An unknown role fails closed: mutating calls are denied. | Unknown-role test. |
| T6 | Hostile YAML or TOML: huge files, `__proto__` keys, unknown keys. | Files over 64 KB are rejected. Unknown and prototype keys are rejected. Ids must match the file name. | Parser reject table. |
| T7 | A process graph built to hang the validator. | At most 100 stages; the walk is iterative and visits each stage once. | Size-cap test. |

## Rollback plan

- `org.enabled` defaults to `false`. With it off and `SAW_ROLE` unset, every code path is v1's. The v1 suite runs both ways (acceptance item 1).
- Everything new lives in new modules (`cli/src/org/`) and new files (`roles/`, `teams/`, `processes/`). Nothing is migrated or rewritten, so reverting the merge commit restores beta.1.
- An open task started under the kernel keeps working after a revert: the extra `process` and `role` fields in `.saw/task.json` are ignored by v1.
