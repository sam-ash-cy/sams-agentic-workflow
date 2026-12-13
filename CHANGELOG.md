# Changelog

All notable changes to this project. Versions follow [Semantic Versioning](https://semver.org); entries are generated from Conventional Commits by `saw release`.

## [Unreleased]

Release 2.0.0. No date until it ships.

### Breaking changes in 2.0.0

- `automation = "auto"` is the default: a prompt opens a task, parallel sessions are allowed, and Trail is on whenever `trail` is on PATH. `automation = "assisted"` keeps the 1.x behaviour; `manual` also stops tasks opening themselves
- softer gates under `auto` (plan 15 Part I): `verify.mode` stays hard; routing, test-first, tokens, style and Trail only nudge. Context saving is enforced: a nudge at 70%, a hold at `context.force_at = 0.9`
- branch names must be `<type>/<description>` (Conventional Commits types) before a commit or push; the default branch is exempt ([#115](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/115))
- review checks (code, security, architecture, data, scope, port) pass only on a signed verdict from the reviewer subagent; `saw task record <review> pass` alone no longer counts
- `verify.max_review_rounds` is 2 and a hard stop; after that the owner decides with `saw task waive` or `saw task reopen` ([#112](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/112))
- Trail is required: `saw init` builds the index and `saw doctor --fix` repairs it ([#98](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/98))
- removed (plan 15 stage 1): `saw review-session` and `[review_session]`, `saw split`, `saw autopilot` and `[autopilot]` (its queue is `plan.queue`), and `[sessions]`. `saw migrate` backs each file up, unsets them and rewrites `review_session` evidence to `signed`. `saw next`, `plan`, `start` and `roadmap` print a deprecation note; the implementer agent stays deprecated
- the `guardrail-hook`, `pre-pr-gate`, `context-guard` and `secrets-redactor` mods are part of the core; `trail-nudge`, `context-saver`, `render` and the `engineering` companion are gone. The default mods are `prompt-band`, `dashboard-pane` and `workflow-pane`
- protected branches by default: `branch.protected = ["<default>", "release/*"]` denies a commit, merge, cherry-pick, rebase or push that lands on one (refspec forms included). `saw branch allow <branch>` lets one through; `pr.required` nudges when commits have no PR
- the Stop gate no longer repeats itself: a block identical to the last one (same task, missing and failed checks, working-tree contents) lets the agent stop with a one-line status, and a `saw run` in flight (`.saw/running/`) lets it stop quietly. Any edit, check result or review blocks again; commit, push and PR still need Verified
- no hook re-prompts when nothing changed (`cli/src/hooks/once.ts`, `.saw/hook-seen.json`, cleared after a compact): prompt notes and the stale-task note show once per session and again only when they change; format and failure notes once per file per task; a repeat deny still denies, in one line ("denied again: <rule>"). The guards' state files (`.saw/pr-state.json`, `.saw/running/`, `.saw/stop-block.json`, `.saw/hook-seen.json`) are off limits to tools
- rm-guard: a bare `cd`, `cd -`, `popd`, `env -C`, a subshell, a missing path that isn't ignored, and a link out of the repo all ask instead of passing; `git checkout <word>` moves the branch only when git knows `<word>` as a branch
- agents get 40 turns: `review.max_turns` (default 40) sets `maxTurns` in every saw agent file at session start, and each diff reviewer (code, data, port, scope, security) starts from `git diff --stat`, reads only the changed files that bear on its check, and sends a partial verdict rather than none
- merged-PR guard: `pr.after_merge = "ask"` (`ask`, `deny`, `off`) stops a commit or push on a branch whose PR was merged or closed (state from `gh pr view`, cached 5 minutes). `saw branch fresh <type>/<kebab>` moves the work to a new branch from the updated base, carrying uncommitted changes and the commits made after the merge. A one-line note at session start and on the next prompt, with a retarget hint for a stacked PR; skipped with a note without `gh` or offline
- owner overrides (`saw task waive|reopen|adopt|stop-reviews`, `saw context continue`, `saw adr unlock`, `saw branch allow`) run from Claude Code under a native permission prompt; text in a prompt never waives a review. `saw task start` refuses to replace an open task without `--force`
- the style check never blocks or rewrites a reply: an overrun is one line of context on the next turn. `saw migrate` rewrites `style.mode = "hard"` to `"soft"`
- recursive deletes are judged by target (`safety.rm_rf`): cleanups of untracked paths go through, tracked paths ask, and roots, home, the repo, `.git` and anything outside it are denied. The PowerShell tool gets the same command rules as Bash
- 2.0.0-beta.5: CI fails a PR into `main` or `release/*` that changes shipped code (`cli/`, `hooks/`, `skills/`, `agents/`, `mods/`, `packages/`) without bumping the root or the changed mod's `plugin.json` version; docs-only PRs pass
- completed ADRs are locked (`saw adr unlock <n>`); the signing-key guard matches only the saw home, not the project's `.saw/`

### Features

- Trail as a first-class requirement: `saw init` builds the index, SessionStart asks once when Trail is missing, unindexed or stale, `saw doctor` checks it, `--fix` repairs it, and `task start` and post-commit rebuild a stale index ([#98](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/98))
- org dispatcher and runners (plan 03) with the bus and board (plan 02) ([#105](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/105)); the dev team and SDLC process (plan 04 PR A) ([#109](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/109))
- `saw task waive` takes several checks at once ([#108](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/108))
- project lifecycle (plan 14 WP12.2-12.6): `saw start` runs init if needed and prints the architecture interview, one question at a time with a recommendation each, then opens the foundation task ([#100](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/100)); `saw roadmap check | approve` validates `docs/plans/roadmap.md` (features of about one hour) and records the owner's one approval, signed and owner-only; `saw next` (or `saw next --ticket <ref>`) writes the feature's spec, the done contract in `docs/features/<slug>.md`, and opens its task; a Verified `saw task end` marks the item done and the spec shipped
- `saw init` on a repo with code detects the stack, records it as an ADR with a `stack:` block (plan 12's input) and fills AGENTS.md's blank command lines; `saw start` then asks only what the code doesn't say
- org module split out of core (ADR 0005): roles, teams and processes move to `packages/org/` with their own plugin `saw-org`, released with saw. Opt in with `saw org enable` (off by default; `/workflow-setup` asks "Run a team of agents?"). With it off, core loads no org code; `saw role|team|process|org lint` say the module is off. Core talks to the org only as a separate process, and `saw api task|checks|review|guard|handoff --json` is the stable interface the org calls. A test fails if core imports the org ([#99](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/99))
- settings dashboard: `saw dashboard --serve` lists your projects (`saw projects`, `~/.saw/projects.json`) and edits every setting at the global, shared-project and only-me layers, switches mods on or off, and shows each project's statistics. Reached through a one-use launch address and a session cookie; writes also need the dashboard's origin and csrf key, and `saw guard` denies an agent talking to its API
- `dashboard-pane` mod: `/dashboard-pane` opens the dashboard in a pane beside the chat (native view of the dashboard's JSON API; settings, mods and projects, writes included). It starts its own server on a free port (`saw dashboard --serve --port 0`, now allowed), trades the launch code at `GET /pane-session?k=<code>`, and stops the server when the pane closes. The browser dashboard is unchanged
- `dashboard-pane`: card layout with On/Off switches, a settings filter, group buttons, and project and mod cards with their status; a toast names the setting once the server reads the change back, and a mismatch is warned about in the pane
- `saw projects list | add | remove`; `saw init` and `saw task start` register the folder they run in
- `isKnownKey` rejects `__proto__`, `constructor` and `prototype` segments, so `saw config set verify.__proto__.run` can no longer reach the prototype chain

### Fixes

- 2.0.0-beta.6: `saw doctor` reported the plugin and every mod as disabled on Windows, where `claude plugin list` marks entries with `>` rather than `❯`, so each entry ran on into later plugins; it now reads only the entry's own `Status:` line. `saw migrate --global` rewrites only `~/.saw/config.toml` and the retired mods, no longer the project's tracked `workflow.toml`. The `context.force_at` hold now lifts on the first prompt after `/compact`; it used to read the pre-compact usage still in the transcript and keep holding
- install (WP0): executable `saw`, an isolated test `SAW_HOME`, beta.2 manifests and install docs ([#96](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/96)); the suite no longer writes to the real `~/.saw/projects.json` ([#97](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/97))
- guard: checks the repo a command acts on, not the session's checkout ([#106](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/106)); rewrites a saw agent's model instead of denying the call ([#111](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/111)); doesn't read shell redirections as branch names ([#114](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/114)); exempts the default branch from the branch naming rule ([#115](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/115))
- review: signed reviews survive line-ending and BOM-only changes ([#108](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/108)); a reviewer's verdict is signed in the sibling worktree it names ([#113](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/113)); `verify.max_review_rounds` is a hard stop and `saw task reopen` is owner-only ([#112](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/112))
- tests: parallel shards, shared git fixtures, quiet runs and a 15 s timeout ([#104](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/104))
- `dashboard-pane`: on Windows, where `saw` on PATH is a shell shim that cannot be spawned without a shell, the pane finds the checkout (`where saw`) and runs its CLI with bun. macOS and Linux run `saw` directly, as before

### Docs

- README and install/update guide simplified ([#110](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/110)); v2 docs overhaul: `docs/CONFIG.md`, `docs/GLOSSARY.md`, uninstall and release-channel how-tos, Get started rewritten for `auto`

### Removed

- ECC support: the optional ECC plugin, `features.ecc`, `SAW_WITH_ECC` and the doctor checks for it. A leftover `features.ecc` in your settings is ignored with a warning.

## [2.0.0-beta.2] - 2026-11-30

### Features

- org kernel (plan 01): role, team and process files, the business config layer between global and project, `saw org lint`, and `SAW_ROLE` identity in the guard (role grants only tighten; an unknown role fails closed). New commands: `saw role list|show|new`, `saw team list|show`, `saw process show`. `org.enabled` is off by default; tasks record process, role and team ([#93](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/93))
- review loop: the Stop gate doesn't ask to rerun reviewers already running; `verify.max_review_rounds` defaults to 2 under `auto`; `saw task waive <review> --reason` is an owner-only, signed override ([#93](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/93))
- low-risk lane: a docs-only diff (`verify.low_risk.paths`, minus `verify.low_risk.exclude`, sensitive and critical paths) owes `verify.low_risk.run` instead of its tier's checks; `saw task waive` accepts any check and counts toward Verified ([#95](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/95))
- `saw doctor --fix` forgets registered projects whose folder is gone; plain `saw doctor` counts them

### Fixes

- `bin/saw` and `bin/saw.cmd` are committed executable, so `saw` runs from PATH; CI fails if they lose the exec bit
- tests always run with a temporary `SAW_HOME` (root `bunfig.toml` preload), so a plain `bun test` no longer writes to the real projects registry
- manifests say 2.0.0-beta.2 (they still said beta.1 after the org kernel merged)

### Docs

- one install route in the README: clone, `bin/` on PATH, bootstrap, then `/workflow-setup`; prerequisites listed (bun, git, claude, gh 2.94+, gitleaks, Trail optional; required from 2.0.0)
- [upgrade guide from 1.x to 2.0](docs/how-to/upgrade-v2.md)
- plan 13: every step learns from its failures ([#94](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/94))

## [2.0.0-beta.1] - 2026-11-29

### Features

- automation baseline (plan 00): `automation = auto | assisted | manual`, with `auto` the default. Tasks open from the prompt, reviews are signed by reviewer subagents at SubagentStop, branch names follow `<type>/<description>`, commit and push to feature branches without asking (never the base, never force), `.gitignore` hygiene, a PreCompact hook that keeps the task state, `saw migrate` for merged and deprecated settings, and a doctor warning when the installed plugin snapshot is stale. `assisted` keeps v1 behaviour; a committed `workflow.toml` can only tighten guardrails ([#92](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/92))

### Fixes

- `saw run` finds Git for Windows' `sh` when PATH has none, instead of falling back to cmd ([#92](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/92))

### Docs

- 2.0.0 org-kernel architecture, ADR 0001 and plans 01-11 ([#90](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/90)); automation-first audit, plan 00, plan 12 and ADR 0002 ([#91](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/91))

## [1.0.4] - 2026-11-11

### Features

- dashboard-pane is installed by default: the bootstrap and `/workflow-setup` install it, and `saw doctor` flags it when missing
- add saw plan to turn a goal into ADRs, a roadmap and proposed queue items ([#87](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/87))
- soft defaults, timed doctor --hooks and guard read fast path ([#85](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/85))
- queue dependencies, stacked branches and tier auto-approval ([#84](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/84))
- saw eval --ab and saw adoption --features ([#88](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/88))
- acceptance criteria on tasks, enforced by the gate ([#86](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/86))
- card layout, switches, filter and a saved toast ([#82](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/82))
- open the dashboard in a Claude Code pane ([#79](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/79))
- edit settings, mods and projects from the live dashboard ([#78](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/78))

### Fixes

- read the plan queue and ADRs in one step, closing a file-system race (CodeQL)
- compare canonical paths, so macOS /private/var and Windows short-name temp dirs count as inside the project
- find the saw checkout when the host has no saw on PATH ([#81](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/81))
- run saw through bun when its PATH shim cannot be spawned ([#80](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/80))

## [1.0.3] - 2026-11-11

### Fixes

- line the cost and task-state lines up with the button labels ([#76](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/76))

## [1.0.2] - 2026-11-11

### Features

- opt-in `verify.mode = "hard"`: holds commit, push and PR until the task is verified ([#70](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/70))
- opt-in `routing.mode = "hard"`: denies edits until a task is open ([#69](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/69))
- enforcement stage 3 (task state, adoption, preset, workspace init, subagents, auto-routing) ([#71](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/71))

### Fixes

- close the paths to Verified without verifying; a required check with no command now shows as Not verified ([#72](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/72))
- make hard routing and verify modes opt-in ([#73](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/73))

## [1.0.1] - 2026-11-10

### Features

- opt-in release-branch flow with `release.flow = "release-branch"` and `saw release tag` ([#67](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/67))
- ship through a release branch; only release and hotfix/* merge into main ([#64](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/64))

### Fixes

- tag releases on main after the release branch merges ([#65](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/65))
- clear plugin directory pattern holds ([#61](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/61))
- plugin directory review findings ([#60](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/60))
- give each hook its own entry file for the directory's exact bun command ([#59](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/59))
- pass the plugin directory's install-free launch checks ([#58](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/58))

### Other

- docs: privacy policy covers everything the plugin stores, reads and sends ([#63](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/63))
- docs: plugin listing URLs and privacy policy ([#62](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/62))
- docs: marketplace-ready README, full feature list and animated demo ([#57](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/57))
- docs: document the 1.0.0 features and settings ([#56](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/56))

## [1.0.0] - 2026-11-10

### Features

- session handoff and saw resume ([#46](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/46))
- advisor step with a configurable model ([#43](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/43))
- render mod based on prismantis ([#45](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/45))
- sync auto-compact settings from workflow.toml ([#47](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/47))
- clearer labels in the prompt band ([#48](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/48))
- tests-first guard for standard-or-higher tasks ([#50](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/50))
- saw task pr-body builds the PR description from commits and checks ([#52](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/52))
- cost band shows task and session spend, warns at a budget ([#51](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/51))
- recommend skills per task ([#49](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/49))
- saw split turns a plan's steps into parallel worktrees ([#53](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/53))
- failure memory tracks recurring failing tests across tasks ([#54](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/54))
- saw doctor reports each mod's install state ([#44](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/44))
- branch guard keeps work off the base branch ([#42](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/42))
- secrets-redactor mod ([#37](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/37))
- versioned releases with saw release, changelog and release workflow ([#38](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/38))
- pin model and effort per phase and tier ([#36](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/36))
- workflow mods with saw mods check and a setup step ([#39](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/39))
- /workflow-setup wizard, living docs, pre_pr.skills ([#34](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/34))
- about-me profile, MCP/skill recommendations, Figma fallback, skill finder ([#29](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/29))
- require_review_evidence, so a review pass needs a report from the task ([#26](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/26))
- enforce per-role models ([#25](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/25))
- docs as a required check, saw profile/explain/task adhoc, retro settings suggestions ([#24](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/24))
- implementer agent, plan in the session and implement on models.roles.implement ([#21](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/21))
- optional pinned ECC plugin integration (features.ecc)
- phase 13, autopilot queue runner, Diátaxis docs, brag and docs step
- unified event log, live dashboard server and optional compose
- phase 12, public release prep (saw sanitize, MIT licence, GETTING_STARTED, unslop pin)
- phase 11, independent audit session per unit of work ([review_session], saw review-session)
- phase 10, session per unit of work ([sessions], saw session-hook); roadmap adds Phase 11 audit session
- audit fixes round 3; command rewrite, skill denies via sync, sessions/worktrees guard, bootstrap scripts and global fragment, init --repo, eval --runs/--dry-run
- audit fixes; every setting acts, guard, budgets, repo settings as code
- phase 9 response style and length; [style] settings, saw style and style-check Stop hook, per-task tone/max-words, style evals; roadmap adds phase 10 session per unit of work
- phase 8 central vault sync and agent adapters
- phase 7 saw retro proposals, retro-promote skill, saw eval with baseline gate, eval cases, promotion_effect panel; context-usage compact nudges
- phase 6 metrics and static dashboard; prompts/ and debug escalation; ADR 0015 repo settings (proposed)
- phase 5 project template, docs vault, CI and pre-commit hook; init --type/--hooks
- phase 4 reviewer agents with model routing, pinned deps and saw deps; ADR 0014 autonomous runner (proposed)
- phase 3 router, playbooks, task/run/gate commands and Stop-hook verify gate
- phase 2 saw CLI core: layered settings, safety guard, config/doctor/init/sync

### Fixes

- pre-pr-gate runs saw through cmd /c when it can't spawn it directly ([#41](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/41))
- never let a missing companion or bad settings stop saw loading ([#40](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/40))
- drop exists-then-read on skill tracking file (CodeQL js/file-system-race) ([#33](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/33))
- resolve CodeQL file-system-race and comment-stripping alerts ([#32](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/32))
- let Claude Code write its plan and memory files; drop the per-prompt nudge banner ([#22](https://github.com/sam-ash-cy/sams-agentic-workflow/pull/22))
- real-project run bugs B7-B14
- only a leading ~ counts as home, so Windows short names don't ask
- log failed agent tool calls and hooks that can't read settings, reword a comment sanitize flagged
- ignore quoted data in deny matching, scope settings asks to this project
- gate blocks once per untasked edit, reject unknown verify extends, log every format-hook run, profiles say merge
- route untasked edits, check the plugin install in doctor, log autopilot steps as events
- bootstrap.ps1 compares content instead of Get-FileHash (not loaded on CI runners)
- sort template walk so init/upgrade output is stable across filesystems
- gate requires real runs for mechanical checks, skips unconfigured ones, survives a truncated check log
