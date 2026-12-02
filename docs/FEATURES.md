# Features

Every feature below is a setting. Switch any of them on or off for all your projects, for one repo, or just for yourself in one repo.

| Layer | File | Committed | Use it for |
|---|---|---|---|
| default | built in (`cli/src/defaults.ts`) | n/a | every key has one |
| global | `~/.saw/config.toml` (`$SAW_HOME`) | no | your defaults for every project |
| project | `workflow.toml` | yes | the team's settings for this repo |
| local | `workflow.local.toml` | no (gitignored) | your settings for this repo |

Later layers win, and a per-command `--set key=value` overrides all four for that call. Guardrails (`safety.*`, `autonomy.*` and a few others) only tighten from `workflow.toml`, so a cloned repo can't loosen them on your machine. `saw explain <key>` shows which layer set a value and why another was ignored. Every key and its default: [CONFIG.md](CONFIG.md).

```bash
saw config set features.tdd false --scope global      # every project
saw config set features.brag true                     # this repo, committed
saw config set features.budgets false --scope local   # just you, this repo
saw explain features.tdd
```

## Automation (v2 defaults)

`automation = "auto"` (the default) turns these on together; `assisted` keeps v1's soft defaults and `manual` turns the automation off. A committed `workflow.toml` can still only tighten guardrails. Details per key: [CONFIG.md](CONFIG.md#automation-v2-defaults).

| Feature | `auto` | `assisted` | Key |
|---|---|---|---|
| Automation level: one key sets the presets below; keys set in the same layer win | auto | assisted | `automation` |
| A code prompt opens a full task (rules classifier, no model call); questions, chat and plan mode are skipped; `saw task reclassify` fixes it once | start | open | `routing.auto` |
| Write-shaped shell commands (`>`, `tee`, `sed -i`, `mv`, `rm`, `git apply`) need an open task | on | on | `routing.mode` |
| Every enforcement mode hard (routing, verify, tdd, tokens, style, sessions) | hard | soft | `*.mode` |
| Branch names follow `<type>/<description>` (Conventional Branch: lowercase, digits, hyphens, dots); guard denies `switch -c`, `checkout -b`, `branch`, `worktree add -b` and pushes to other names (the default branch `main`/`master`/`branch.base` is exempt; committing on it is still blocked by `features.branch_guard`) | on | off | `branch.enforce_names`, `branch.types` |
| Base branch detected (`gh`, `origin/HEAD`, `main`, `master`), cached a day | auto | main | `branch.base`, `repo.protect.branch` |
| Fetch and fast-forward the branch at task start (never rebases) | on | off | `branch.fast_forward` |
| Signed reviews: only a reviewer subagent's verdict, signed at SubagentStop, passes a review check; `saw task record code_review` from the main session doesn't count | signed | off | `verify.require_review_evidence` |
| Reviewers picked from the diff: code + security (≤10 lines), + scope (≤100), the full set above that or on auth, crypto, secrets and CI paths; `data-reviewer` on migrations, data access and auth; `port-reviewer` when the task has `--port-from` | on | n/a | `agents/*-reviewer.md` |
| Read-only reviewers: write-shaped Bash from a reviewer agent is denied, and a reviewer that edited files isn't signed | on | on | |
| Stop block cap written to Claude Code's settings by `saw sync` | 3 | Claude Code's default | `verify.stop_block_cap` |
| Commit and push to a convention-named feature branch without asking (never the base branch, never force); `gh pr create` asks; merge, deploy and publish stay denied | allow | v1 levels | `autonomy.actions.commit`, `autonomy.actions.push`, `safety.push` |
| `saw sync` writes the matching Claude Code allow, ask and deny rules (tracked in `.saw/permission-rules.json`) and the global CLAUDE.md branch-types line | on | on | |
| Trail first: raw grep, cat and `sed -n` on source are denied until a trail call has run in the task; a warning on every prompt while trail is missing | hard (`features.trail` when `trail` is on PATH) | soft | `trail.mode`, `features.trail` |
| Model pairing by tier: implementer, reviewer, second opinion on critical | on | v1 roles | `models.roles.implementer.<tier>`, `models.roles.reviewer.<tier>`, `models.roles.second_opinion.critical` |
| Cost caps for headless runs (0 = none) | 1 / 5 / 15 / 30 USD per task, 50 USD a day, 200 turns | 0 | `budgets.task.<tier>`, `budgets.daily_usd`, `budgets.max_turns` |
| `.gitignore` hygiene on `init`, `doctor --fix` and `task start` (`.saw/`, `workflow.local.toml`, `.claude/settings.local.json`, `graft/`, `.trail/cache/`); `doctor --fix --untrack` untracks a committed `.saw/` | on | on | |
| Compaction keeps the task: PreCompact prints the task, its step and the open review findings; SessionStart after a compact puts them back; the context nudge asks for `/compact`, not a handoff | on | handoff nudge | `features.compact_nudge` |
| Merged feature groups: `insights` (retro, metrics, audit), `context` (style_hook, compact_nudge, budgets), `recommend` (also skill_finder) | on | on | `features.insights`, `features.context`, `features.recommend` |
| Pipeline stages in place of the grilling, task_skills and docs_step toggles | grill, skills, docs | same | `pipeline.stages` |
| Opt-in mod features (moving out to mods) | off | on | `features.obsidian`, `features.about_me`, `features.advisor` (`brag`, `unslop` already off) |
| Deprecated, to be removed: `saw split`, `[review_session]` / `saw review-session`, the implementer agent; `saw migrate` names them and session start says so once | warns | warns | `features.implementer`, `review_session.enabled` |

## All features

The **Default** column below is each feature's own default, which is what `automation = "assisted"` gives you. v2 ships with `automation = "auto"`, which turns several of them harder in one go: see [Automation (v2 defaults)](#automation-v2-defaults) above. "Key" is the setting that controls it. Optional extras need the external dependency installed first.

| Category | Feature | Default | Key | Needs |
|---|---|---|---|---|
| Routing | Tier + playbook per task, `saw task start` steps | on | `[routing]` | plugin |
| | Routing enforced (hard: edits wait for an open task; shell writes still hit the Stop gate; session start says when a repo has no `workflow.toml`) | hard under `auto`; soft under `assisted` | `features.verify_hook`, `routing.mode` | |
| | Grilling (clarifying questions) on complex and critical | on | `features.grilling`, `routing.always_grill` | |
| | Branch guard: tasks branch (or worktree) off `main`; no commits on it | on | `features.branch_guard`, `[branch]` | |
| | Skills named per playbook at task start | on | `features.task_skills`, `[task_skills]` | the named plugins |
| | Test-first step (soft: the step only; hard, the `auto` default: code edits wait for a failing `saw run test`) | on | `features.tdd`, `tdd.mode` | |
| Verification | Mechanical checks, quiet output, full logs kept | on | `[checks]`, `[output]` | your commands |
| | Required checks per tier (tiers can `extends`) | on | `[verify]` | |
| | Gate: block "done" until checks pass | on | `features.verify_hook` | plugin |
| | Acceptance criteria: `saw task start --accept "<criterion>"` (repeatable) or `saw task accept add`; each is recorded as `accept:<n>` (a pass needs `--note`), and the task isn't Verified until all pass. Tasks without criteria are unchanged | on | `features.verify_hook` | |
| | Format after each edit | on (needs `checks.format`) | `features.format_hook` | |
| | Docs step on feature and foundation tasks | on | `features.docs_step` | `engineering` plugin (installed by bootstrap) |
| | Living docs: flag blank docs and reference drift at task end; docs step on debug/integration/hardening | on | `features.living_docs` | |
| | Review evidence required for a review pass | signed under `auto`; off under `assisted` | `verify.require_review_evidence` | |
| | Verification enforced (hard: no commit, push or PR while the open task isn't Verified or is below its tier floor, or, with no task open, while the tree has changes no Verified task covers; `saw task retier` raises the tier) | hard under `auto`; soft under `assisted` | `features.verify_hook`, `verify.mode`, `routing.trivial_max_files`, `routing.trivial_max_lines`, `routing.critical_paths` | |
| | Low-risk lane: a diff that touches only docs (`*.md` and doc files under `docs/`; not skills, agents, hooks, prompts, rules, CLAUDE/AGENTS files, CI, `docs/COMMANDS.md` or a sensitive or critical path), judged from the repository's top over everything no Verified task covers, owes `verify.low_risk.run` (none by default) instead of its tier's checks, so it commits with no test or review; `saw task status` says Verified and why. `trivial_max_lines` > 0 also covers a tiny trivial-tier diff with no data path. A committed `workflow.toml` can only narrow it | on (docs only) | `verify.low_risk.paths`, `verify.low_risk.exclude`, `verify.low_risk.run`, `verify.low_risk.trivial_max_lines` | |
| | Owner waiver: `saw task waive <check> [<check>...] --reason "<why>"`, from your own terminal (not Claude Code), skips one or more checks on the open task (a review, or a mechanical one such as `test`); it counts toward Verified and shows in `saw task status` and the report | on | | |
| | Review cap (`verify.max_review_rounds`): once a reviewer has signed that many verdicts on a task without a pass, the guard denies launching it again and denies commit and push, a later verdict isn't recorded, and the agent asks you one question: "Run another round" (`saw task reopen <check> [--rounds N]`) or "Accept as verified, commit and push" (`saw task waive <check>`). Both are owner only, from your own terminal | on | | |
| | Cosmetic changes keep a signed review: a later change that only touches line endings (CRLF/LF) or a leading BOM in files the reviewer already saw doesn't make the verdict stale; added, removed or binary files, or any real edit, still do | on | | |
| | Unconfigured checks: a required check with no `checks.<name>` command makes the task Not verified ("not configured"), unless listed in `verify.allow_unconfigured`; session start and `saw doctor` warn when no `checks.*` command is set | on | `checks.<name>`, `verify.allow_unconfigured` | |
| | Stale tasks (a task another session left open denies edits until `saw resume` or `saw task end`) and unverified exits (`saw task end --reason`, shown at the next session start) | on | `routing.mode` | |
| | Enforcement preset: `strict` sets the routing, verify, tdd, tokens, style and sessions modes hard, `relaxed` sets them soft, `custom` leaves each to its key (`saw config show --resolved` names the preset as the source) | custom | `enforcement` | |
| | Auto-routing by rules (no model call): with no task open, the router nudge proposes `saw task start --tier <t> --playbook <p>` (`suggest`), or saw opens a provisional task that holds commits until `saw task retier` or `saw task start` confirms it (`open`, the default; with `routing.mode = "soft"` an edit made with no task open also opens a provisional standard / feature task instead of a Stop block) | open | `routing.auto` | |
| | Subagent coverage: subagent edits and commands pass the same routing, verify and tier-floor guards; SubagentStop logs their edits against the open task, or arms the untasked-edit Stop check | on | `features.verify_hook` | |
| | Adoption report: tasks opened against Stops, Stops and prompts with no task, routing and verify denials, unverified exits, retiers, tier spread (`saw adoption`, and a dashboard card) | on | `dashboard.panels` (`adoption`) | |
| | Feature usage: trigger count per feature and mod, zero counts as candidates to cut, unmeasurable ones listed apart (`saw adoption --features`) | on | | |
| | Saw on vs off: the eval suite with and without saw's hooks, per-case and total pass rate, tokens and cost (`saw eval --ab`, `.saw/evals-ab.json`) | on | `evals.runs`, `evals.max_token_increase` | |
| Reviews | Code and security review on standard+ | on | `features.code_review`, `features.security_review` | |
| | Advisor consult on standard+ (Claude Code's advisor, Opus 5.5 by default) | on | `features.advisor`, `advisor.model` | |
| | PR description from commits and checks (`saw task pr-body`) | manual | | `gh` |
| | Review agents (code, security, architecture, UI, research) | on | `[models.roles]`, `[models.phases]` (model + effort per phase and tier) | plugin |
| | Independent read-only review session per unit (**deprecated**: use the signed reviewer subagents) | off | `[review_session]` | `claude` CLI |
| | Whole-project auditors on chosen triggers | on | `features.audit`, `[audit]` | auditor skills |
| Safety | Guard hook: deny-list, push, destructive and deploy approval, no secrets | on | `[safety]` | plugin |
| | Autonomy per action (commit, push, PR, deps, sessions, global edits) | propose / ask | `[autonomy]` | plugin |
| Context and tokens | Token budget per tier (`soft` warns, `hard` stops) | hard under `auto`; soft under `assisted` | `features.budgets`, `[tokens]` | |
| | `/compact` and handoff nudges | on | `features.compact_nudge`, `[context]` | |
| | Claude Code auto-compact set from settings | inherit | `context.autocompact`, `context.autocompact_window` | |
| | Task and session cost above the prompt, budget warnings, and the task state: "no task open" in a saw project, else tier, playbook and verification label (terminal `claude` only: mod bands and panes don't draw in the desktop app) | on | prompt-band `budgetUsd` | prompt-band mod |
| | Handoff card on stop, `saw resume` in the next session | on | | plugin |
| | Model per agent role | routed | `[models]` | |
| | Reply tone and word cap, checked on Stop | on | `features.style_hook`, `[style]` | |
| | Trail code map in task steps (Trail is required; under `auto` the preset also sets `trail.mode = "hard"`: raw grep and cat on source wait for a trail call) | on under auto when `trail` is on PATH / off under assisted | `features.trail` | Trail CLI |
| Sessions | One session per phase, stage or feature | hard under `auto`; soft under `assisted` | `[sessions]` | |
| | Worktree per complex task | on | `features.worktrees` | |
| | Split a task across sessions | off | `features.parallel_sessions` | |
| | `saw split` (**deprecated**: use `saw org run`): a plan's branch headings become parallel worktrees | manual | `branch.base` | |
| | Implementer agent writes planned units (**deprecated**) | off | `features.implementer` | |
| UI and launch | unslop UI polish in the design playbook | off | `features.unslop` | unslop skill |
| | Launch video after feature PRs | off | `features.brag` | brag skill, Hyperframes |
| Knowledge | `docs/` vault (decisions, learnings, plans, features) | on | `saw init` | |
| | Central personal vault index | on (needs `vault_path`) | `features.obsidian`, `[knowledge]` | |
| Metrics | Per-task metrics and event log | on | `features.metrics`, `[logging]` | |
| | Static or live dashboard | on | `features.dashboard`, `[dashboard]` | |
| | Retro proposals and settings suggestions | on | `features.retro`, `[retro]` | |
| | Failure memory: recurring failing tests flagged and proposed | on | `features.retro`, `retro.repeat_threshold` | |
| | Eval suite with baseline comparison | manual | `[evals]` | `claude` CLI |
| Agents | `AGENTS.md` for Codex, Cursor, Gemini CLI | claude only | `[agents]` | |
| GitHub | Repo settings as code (`saw repo plan/apply`) | off | `[repo]` | `gh` |
| Supply chain | Pinned third-party skills, licence check | on | `[deps]` | |
| Release | `saw sanitize` for secrets, paths, emails, names | manual | `[release]` | |
| | `saw release`: version bump, CHANGELOG from Conventional Commits, annotated tag | manual | `[release]` | |
| | Release-branch flow: cut on `release/vX.Y.Z` or `hotfix/*`, merge into `main`, then `saw release tag` | off (`main`) | `release.flow` | |
| Automation | Autopilot: approved queue, one headless session + PR per item | off | `[autopilot]` | `claude` CLI, `gh` |
| Automation | Autopilot chains: `needs:` dependencies stack on the previous item's branch; `auto_approve_tiers` runs trivial/standard `[proposed]` items | off (`[]`) | `autopilot.auto_approve_tiers` | autopilot |
| | Planner: `saw plan "<goal>"` writes ADR drafts, a roadmap and validated `[proposed]` queue items | manual | `[plan]` | `claude` CLI |

## Project lifecycle

| Feature | Default | Command | Notes |
|---|---|---|---|
| Start a project: init if needed, the architecture interview (one question at a time, each with a recommendation), ADRs with a `stack:` block, a UI direction, a roadmap of ~1-hour features | manual | `saw start` | Ends at one owner approval |
| Roadmap check and owner-only signed approval | manual | `saw roadmap check`, `saw roadmap approve` | A content change needs approving again |
| Spec per feature: the done contract in `docs/features/<slug>.md` (acceptance criteria, files in scope, tests, docs, ADR needed?, risk flags) | on with `saw next` | `saw next`, `saw next --ticket <ref>` | Auth, payments and data risks raise the tier to critical |
| Continue a project: the next approved item becomes a spec and a feature task; a Verified end marks it done | manual | `saw next` | |
| Existing repos: `saw init` records the detected stack as an ADR and fills AGENTS.md's commands; the interview skips what was detected | on | `saw init`, `saw start` | |

## Org module (opt-in)

Roles, teams and processes as files, a business layer, and identity in the guard. Most people never need it. A separate opt-in module ([ADR 0005](decisions/0005-core-lifecycle-org-module.md)): source in `packages/org/`, plugin `saw-org`, released with saw. Off by default: `saw org enable` turns it on, `saw org disable` off. With it off, core loads no org code and the org commands say so. Details: [CONFIG.md](CONFIG.md#org-module-org).

| Feature | Default | Key | Needs |
|---|---|---|---|
| Role files `roles/<id>.md` (YAML frontmatter, so also a Claude Code agent file) from project, business, `~/.saw/roles/` and built-in scopes; `saw role list\|show\|new` | on (read when used) | | |
| Team files `teams/<id>.toml` and process files `processes/<id>.toml`; `saw team list\|show`, `saw process show` | on (read when used) | | |
| `saw org lint`: schema check of every file, plus unreachable stages, unknown owners and ungated cycles in each process | manual | | |
| Work items: each task records `task.process`, `task.role` and `task.team` | off | `org.enabled`, `org.default_process`, `org.default_team` | |
| Business layer `~/.saw/businesses/<id>/business.toml`, between global and project, only for projects it lists | off (`""`) | `org.business` | |
| Identity: `SAW_ROLE` applies a role's grants, which can only tighten the layers; an unknown role, or the org being off, denies file changes | off (unset) | `SAW_ROLE` env | `org.enabled` |
| Built-in `solo` role and `sdlc-v1` process (`packages/org/templates/`) | on (with the org) | | |
| Engineering pack (`packages/org/templates/packs/engineering/`): roles product-owner, architect, tech-lead, qa-engineer, tech-writer, release-manager; the plugin's `agents/*.md` load as built-in roles; teams `engineering` and `engineering-core` (three roles); process `sdlc` (discover, design, risk, plan, build, verify, review, document, release) with tier -> stage selection | on (with the org) | `org.default_process`, `org.default_team` | |
| Rework: `saw board rework` sends verify or review back to build, logs a mistake line per loop, escalates on a repeated fingerprint or past the limit | on (used when called) | `sdlc.max_rework` | |
| Disagreement escalation to the lowest common manager, then the human; `saw org standup` digest | on (used when called) | | |
| `saw org enable \| disable [--scope ...]`: turn the org module on or off | off | `org.enabled` | |
| `saw api task\|checks\|review\|guard\|handoff --json`: core state as JSON, the stable interface the org (or any tool) calls; `CORE_API_VERSION` 1 | manual | | |

### Org module: bus and board

Messages and work items that last without an agent running. Details: [CONFIG.md](CONFIG.md#org-module-bus-and-board).

| Feature | Default | Key | Needs |
|---|---|---|---|
| Work board: items under `.saw/org/board/`, compare-and-swap on `rev`, claims as leases; `saw board add\|list\|show\|claim\|release\|move` | on (used when called) | `board.lease_minutes` | |
| Gates on `saw board move`: the stage's gate evidence and the next stage's artifacts, the missing one named | on | | a process file |
| Message bus: threads under `.saw/org/threads/`, inboxes by role, team and topic; `saw msg send\|inbox\|ack\|thread` | on (used when called) | | |
| Send checks: secret patterns, trust no higher than the origin, handoff artifacts; escalations up `reports_to` to `human`; architectural decisions as ADR drafts | on | | |
| Git transport on the orphan `saw-org` branch, never main (nor a branch holding anything but the bus); push through autonomy; pulled items and messages checked, remote human evidence dropped | off (`fs`) | `bus.transport`, `bus.branch` | git remote |
| GitHub mirror: one issue per thread, redacted bodies, replies read back as external | off | `features.bus_github`, `autonomy.actions.bus_post` | `gh` |
| Retention: threads of done items pruned, with a tombstone every transport carries so peers settle the same way | 90 days | `bus.retention_days` | |

### Org module: dispatcher and runners

Work on the board gets picked up by the right role, locally. Code in `packages/org/`; core runs its CLI as a separate process. Details: [CONFIG.md](CONFIG.md#org-module-dispatcher-and-runners).

| Feature | Default | Key | Needs |
|---|---|---|---|
| `saw org tick\|run\|stop\|status`: claim ready items for their stage owner, start the role's runner with an assignment, collect results | on (used when called) | `org.max_concurrent`, `org.tick_seconds` | roles and a process |
| Budgets per role, team and business, hard stop at the cap | no caps | `budget.usd_per_day` (role), `budget_usd` (team), `org.budget_usd` | |
| Crash handling: release, retry, then block and escalate | 2 retries | `org.max_retries` | |
| Runners: `worktree`, `session` (headless `claude -p`), `subagent` (queued for the session) | worktree | `runners.default`, `runners.<id>.enabled`, role `runner` | `claude` CLI for headless |

## Mods

Add-ons, each its own plugin in this marketplace: `claude plugin install <name>@sams-agentic-workflow`. The bootstrap and `/workflow-setup` install `dashboard-pane` for everyone, and `saw doctor` reports it missing as a problem. The rest are optional.

| Mod | What it does |
|---|---|
| `prompt-band` | buttons above the prompt (Improve, Plan first, Review, Ship check, Compact, Handoff) with usage limits |
| `workflow-pane` | a pane beside the chat: current tier, playbook, verification label and which checks passed or are missing; "no task open" in a saw project with none |
| `dashboard-pane` | **installed by default.** The settings dashboard in a pane beside the chat (`/dashboard-pane`): switch settings and mods and manage projects; starts its own local server and stops it when the pane closes |
| `render` | themed rendering of replies: tables, headings, code, mermaid, charts (based on prismantis, MIT) |
| `secrets-redactor` | hides secrets, emails and IPs in tool output behind placeholders; blocks hardcoded secrets in edits. Only random-looking literals count as secrets, never code (calls, names, member chains); the placeholder note is shown once per session |
| `context-guard` | warns as context fills; past a limit, holds new prompts until you hand off |
| `context-saver` | trims long command output (full copy kept), skips repeat reads, steers compaction |
| `guardrail-hook` | blocks commits on auto-generated branch names and commit messages with AI attribution |
| `pre-pr-gate` | blocks `gh pr create` until the task's pre-PR skills are recorded |
| `trail-nudge` | reminds the model of the matching Trail command when it greps or reads source |

Ready-made profiles (`saw profile apply solo|team|strict|autopilot`) and goal recipes: [COMMANDS.md](COMMANDS.md#recipes).
