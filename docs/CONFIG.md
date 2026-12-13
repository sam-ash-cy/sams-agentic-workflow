# Configuration keys

Every setting, its default and what it does. To change one: `saw config set <key> <value> [--scope global|project|local]`; to see where a value came from: `saw explain <key>`. Layers and scopes: [COMMANDS.md](COMMANDS.md#scopes). Features grouped by what they do: [FEATURES.md](FEATURES.md).

> **Defaults under `automation = "auto"`.** The tables list each key's own default. `automation = "auto"` (the v2 default) presets several of them harder: every `*.mode` becomes `hard`, `routing.auto` becomes `start`, reviews must be signed, and more. Those presets are in [Automation (v2 defaults)](#automation-v2-defaults). `automation = "assisted"` keeps the values in the tables.

**G** = guarded (tighten-only from `workflow.toml`), **P** = personal (global or local only).

## `[features]`

| Key | Default | Purpose |
|---|---|---|
| `features.grilling` | `true` | Clarifying questions before complex work. |
| `features.tdd` | `true` | Test-first step in task steps. With `tdd.mode = "hard"` and a `[checks].test` command, saw guard denies code edits (test files excepted) on standard-or-higher tasks in `tdd.playbooks` (default feature, foundation, integration, debug) until `saw run test` has failed since the task started. `"soft"` (the key's default; `hard` under `automation = "auto"`): the step only. |
| `features.code_review` | `true` | `code_review` in `[verify]`; off drops it. |
| `features.security_review` | `true` | `security_review` in `[verify]`; off drops it. |
| `features.verify_hook` | `true` | The gate and the no-task router reminder. |
| `features.budgets` | `true` | Token budget warnings per tier. |
| `features.compact_nudge` | `true` | `/compact` and handoff nudges. |
| `features.style_hook` | `true` | The reply word-cap check. |
| `features.format_hook` | `true` | Run `checks.format` after each edit. |
| `features.trail` | `false` | **On under `automation = "auto"` when `trail` is on PATH.** Add the Trail lookup step to tasks. Trail is required in v2. Separately, the `auto` preset sets `trail.mode = "hard"`: raw grep, cat and `sed -n` on source are denied until a trail call has run in the task. |
| `features.obsidian` | `true` | `saw vault sync` into the central vault. |
| `features.metrics` | `true` | Per-task metrics in `.saw/metrics.jsonl`. |
| `features.dashboard` | `true` | `saw dashboard`. |
| `features.retro` | `true` | `saw retro`. |
| `features.branch_guard` | `true` | Never work on `branch.base`: `saw task start` creates `<type>/<slug>` off `origin/<branch.base>` (or a worktree), and saw guard denies commits there and edits during a non-trivial task. |
| `branch.base` | `"main"` | The branch to branch off (global or project layer). |
| `branch.protected` | `["<default>", "release/*"]` | Branches changed only through a PR (glob patterns; `<default>` is `branch.base`). saw guard denies a commit, merge, cherry-pick or rebase there and any push that lands on one (`HEAD:release/x`, `a:main`, `--all`), and says to cut a `<type>/<kebab>` branch and open a PR. `saw branch allow <branch>` lets one change through (you approve it). `[]` in your own layer turns it off. **G** (a committed `workflow.toml` can only add branches) |
| `branch.mode` | `"auto"` | `branch`, `worktree`, or `auto` (a worktree for complex and critical tasks when `features.worktrees` is on, a branch otherwise). |
| `features.advisor` | `false` | Turns on Claude Code's built-in advisor (`saw sync` writes `advisorModel`); standard-or-higher tasks owe an `advisor` check (`saw task record advisor pass`) before the PR. |
| `advisor.model` | `"claude-opus-5-5"` | The model the advisor asks (global or project layer), e.g. `claude-fable-5-2` for critical work. |
| `features.task_skills` | `true` | `saw task start` names the skills in `task_skills.<playbook>` (plus `task_skills.plan` on complex and critical tasks) and how to install missing ones. |
| `features.audit` | `true` | Run `[audit]` auditors on their triggers. |
| `features.worktrees` | `true` | Suggest a worktree per complex task; off denies `git worktree add` / `claude -p`. **G** |
| `features.parallel_sessions` | `false` | Allow splitting a task into sessions. **G** |
| `features.unslop` | `false` | unslop polish step in the design playbook. |
| `features.brag` | `false` | Offer a launch video after feature/foundation PRs merge. |
| `features.docs_step` | `true` | Feature and foundation tasks end with a `docs` check. |
| `features.living_docs` | `true` | `saw task end` flags docs still blank in a project with code, and command/config/API changes without a `docs/reference/` change; debug, integration and hardening tasks get a reference-docs step. |
| `pre_pr.skills` | `[]` | Skills that must run before a PR, e.g. `["security-review", "simplify"]`. Each becomes a required check `skill:<name>` on `pre_pr.tiers` (default standard, complex, critical): record it with `saw task record skill:<name> pass`, or the task stays unverified. |
| `features.implementer` | `false` | *Deprecated.* Standard+ tasks: the session plans and reviews, the `implementer` agent writes code. |
| `features.about_me` | `true` | SessionStart adds the merged about-me profile to the context. |
| `features.recommend` | `true` | Suggest missing MCP servers and skills when a prompt needs them; Figma limit fallback. |
| `features.skill_finder` | `true` | `saw task end` suggests up to 3 skills that fit the finished task. |

`[recommend]`: `mode` (`auto` \| `manual`, default `auto`), `mcp` and `skills` (both `true`) turn either half off.

## `[project]`, `[routing]`, `[autonomy]`

| Key | Default | Purpose |
|---|---|---|
| `project.type` | `"web"` | `web`, `api`, `cli`, `lib`, `infra`. |
| `routing.default_tier` | `"auto"` | `auto` lets the router pick; or force a tier. |
| `routing.always_grill` | `["complex","critical"]` | Tiers that always get grilling. |
| `routing.trivial_max_files` | `3` | The tier floor: a task is at least `standard` once more files than this changed since it started. |
| `routing.trivial_max_lines` | `60` | Likewise for changed lines (added plus removed, new files counted). |
| `routing.critical_paths` | auth, secrets, migrations, `infra/`, `*.tf`, `.github/workflows/` globs | A changed path matching one makes the floor `critical`. Below the floor, the Stop gate and (verify.mode hard) the commit guard block until `saw task retier <tier>`. |
| `enforcement` | `"custom"` | Top-level preset for the five enforcement modes (`routing.mode`, `verify.mode`, `tdd.mode`, `tokens.mode`, `style.mode`). `strict` sets each one no layer set to `hard`, `relaxed` to `soft`, `custom` leaves them alone; a mode you set in any layer stays yours. `saw config show --resolved` lists the filled ones with source `enforcement=<preset>`. **G** (a committed `workflow.toml` can go `strict`, never `relaxed`) |
| `routing.auto` | `"open"` | **`start` under `automation = "auto"`.** With no task open in a saw project, the UserPromptSubmit hook classifies the prompt by fixed keyword and path rules (`RULES` in `cli/src/auto-route.ts`, no model call or network) into a tier and playbook; questions and other non-change prompts classify as none. `suggest`: the router nudge adds the proposed `saw task start` line. `open`: saw opens that task flagged provisional, and `verify.mode = "hard"` holds commits until `saw task retier <tier>` or `saw task start` confirms it; with `routing.mode = "soft"`, an edit made with no task open also opens a provisional standard / feature task, so the Stop gate doesn't block for untasked edits; under soft routing the Stop gate doesn't block a provisional task either (its status still shows, and `verify.mode = "hard"` still holds commits). `off`: neither. |
| `routing.mode` | `"soft"` | **`hard` under `automation = "auto"`.** `hard` (needs `features.verify_hook`, a project with `workflow.toml`): an Edit/Write/MultiEdit/NotebookEdit of a file in the repo, or a write-shaped Bash command, with no task open opens a provisional standard / feature task and goes through, instead of being denied; the agent confirms or changes it with `saw task retier`, and commits stay held until it does. `.saw/`, `.claude/`, the repo's own top-level `plans/*.md` and paths outside the repo are exempt. `soft`: the router nudge and the Stop block only. Working-tree changes made without an edit tool (`sed -i`, redirects) are caught by the Stop block in both modes. |
| `autonomy.level` | `"propose"` | `suggest` (never acts), `propose` (asks before outward-facing actions), `act`. **G** |
| `autonomy.actions.commit` | `"ask"` | `never`, `ask` or `allow`. **G** |
| `autonomy.actions.push` | `"never"` | **G** |
| `autonomy.actions.open_pr` | `"ask"` | **G** |
| `autonomy.actions.add_dependency` | `"ask"` | **G** |
| `autonomy.actions.self_improve` | `"propose"` | How `retro` changes are handled. **G** |
| `autonomy.actions.edit_global` | `"never"` | Edits under `~/.claude` and `~/.saw`. **G** |
| `autonomy.actions.spawn_sessions` | `"ask"` | Starting other sessions. **G** |

## `[tokens]`, `[models]`, `[context]`, `[output]`, `[style]`

| Key | Default | Purpose |
|---|---|---|
| `tokens.mode` | `"soft"` | **`hard` under `automation = "auto"`.** `soft` warns at the budget; `hard` stops at a safe point. |
| `tokens.warn_at` | `0.8` | Share of the budget that triggers a warning. |
| `tokens.budget.<tier>` | `20000` / `150000` / `600000` / `1000000` | Budget for trivial / standard / complex / critical. |
| `models.mode` | `"routed"` | `routed`: model per role; `single`: every agent on the session's model. |
| `models.cheap` / `mid` / `strong` | `"haiku"` / `"sonnet"` / `"opus"` | Model names for each class. |
| `models.roles.<role>` | explore, research: `cheap`; implement, architect, security_review: `strong`; review, ui_verify: `mid` | Class (or model) per agent role. |
| `models.roles.plan` | unset | When set, SessionStart warns if the session runs another model. |
| `models.phases.<phase>.model` / `.effort` | unset | Per-phase model (class or name) and effort (`low`, `medium`, `high`, `xhigh`, `max`). Phases are the role names plus `plan`. Overrides `models.roles.<phase>`. |
| `models.phases.<phase>.<tier>.model` / `.effort` | unset | The same per tier (`trivial`, `standard`, `complex`, `critical`), for the open task's tier. |

What each part forces:
- **Subagents, model: hard.** `saw guard` rewrites a call on a model other than the phase/tier setting to that setting.
- **Subagents, effort: hard when Claude Code reads it.** `saw sync` writes the base effort into `effort:` frontmatter, and Claude Code applies it only if it supports that field. Tier effort overrides are not written, because one agent file can't vary by tier.
- **Main session (plan mode): a setting or a warning.** A hook can't switch the running model. `saw sync --session` sets `opusplan`, which runs plan mode on Opus and the rest on Sonnet, together with `effortLevel` for the next start. Any other pairing only gets a SessionStart warning.

```toml
[models.phases.plan]
model = "opus"
effort = "low"
[models.phases.implement]
model = "sonnet"
effort = "medium"
[models.phases.implement.critical]
model = "opus"
effort = "high"
```
| `context.agents_md_max_lines` | `100` | `saw lint-context` limit. |
| `context.claude_md_max_lines` | `200` | `saw lint-context` limit. |
| `context.window_tokens` | `200000` | Context window size for the nudges. |
| `context.suggest_compact_at` | `[0.5, 0.7]` | Shares of the window that suggest `/compact`. |
| `context.handoff_at` | `0.85` | Share that suggests a handoff. |
| `context.force_at` | `0` | **`0.9` under `automation = "auto"`.** Share of the window at which saw holds edits and shell work until `/compact`, `/clear` or `saw context continue` (yours to run). `0` is off; lower is stricter. **G** |
| `context.autocompact` | `"inherit"` | Claude Code's own auto-compact, written by `saw sync`: `inherit` leaves `autoCompactEnabled` alone, `on`/`off` set it. Global layer: `saw sync --scope global` writes `~/.claude/settings.json`; else `.claude/settings.local.json`. |
| `context.autocompact_window` | `0` | Tokens (100000-1000000) for `autoCompactWindow`; `0` leaves it alone. |
| `output.quiet` | `true` | Passing checks print nothing; failures print their tail. |
| `output.max_lines` | `60` | Tail length on failure. |
| `output.full_logs` | `".saw/logs"` | Where full logs go. |
| `output.rewrite_commands` | `false` | Run a raw `[checks]` command as `saw run <check>`. |
| `style.tone` | `"normal"` | `normal`, `structured`, `detailed`, `verbose`. |
| `style.max_words` | `250` | Prose word cap (code blocks don't count). |
| `style.by_tier.<tier>` | `80` / `0` / `0` / `600` | Cap per tier; `0` uses `max_words`. |
| `style.mode` | `"soft"` | Never blocks a reply or shows you a warning. `soft`: a reply over the cap adds one line of context on the next turn ("last reply ran 125/80 words"), then clears. `hard`: also restates the cap every turn. `off`: no check. `saw migrate` rewrites a v1 `hard` to `soft`. |

## `[checks]`, `[verify]`

| Key | Default | Purpose |
|---|---|---|
| `checks.<name>` | none (`dep_audit` set by `saw init`) | Command for a mechanical check: `test`, `lint`, `typecheck`, `format`, `e2e`, `dep_audit`, or your own. |
| `verify.<tier>.run` | see [tiers](COMMANDS.md#tasks-and-verification) | Checks the tier requires. |
| `verify.<tier>.extends` | complex: `standard`; critical: `complex` | Inherit another tier's checks. |
| `verify.mode` | `"soft"` | **`hard` under `automation = "auto"`.** `hard` (needs `features.verify_hook`, a saw project with an open task): saw guard denies `git commit`, `git push` and `gh pr create` until the task is `Verified` and not below its tier floor, naming the failed and not-run checks. `soft`: only the Stop gate. With no task open, the same commands are denied while the working tree has changes (staged or not, untracked included) that the last `Verified` task close didn't record; a clean tree, or one matching that record, goes to the other rules, so closing a task unverified with `saw task end --reason` no longer lifts the hold. **G** (a committed `workflow.toml` can go hard, never soft) |
| `verify.allow_unconfigured` | `[]` | Required mechanical checks that may have no `checks.<name>` command without blocking `Verified` (shown as skipped). Any other required check with no command makes the task `Not verified` ("not configured"). `saw config set verify.*` from the agent asks you first. |
| `verify.require_review_evidence` | `"off"` | **`signed` under `automation = "auto"`.** `off`; `agent` (a reviewer report via `--report`); `signed` (only a reviewer subagent's signed verdict; the `automation = "auto"` default, see [below](#automation-v2-defaults)). **G** |
| `verify.low_risk.paths` | Markdown and doc files (`**/*.md`, `**/*.mdx`, `**/*.rst`, `**/*.adoc`, and `.txt` and image files under `docs/`) | Low-risk lane: a diff touching only these (and nothing excluded, sensitive or critical) owes `verify.low_risk.run` instead of its tier's checks. `[]` turns the lane off. **G** (a committed `workflow.toml` can only narrow it) |
| `verify.low_risk.exclude` | skills, agents, hooks, prompts, playbooks, rules, roles, templates, mods, CI, `.claude/`, `CLAUDE*.md`, `AGENTS*.md`, `SKILL.md`, `docs/COMMANDS.md`, `docs/about-me.md` | Never low risk, even when they match `paths`: files that change behaviour. |
| `verify.low_risk.run` | `[]` | Checks a low-risk diff still owes (for example a link check). |
| `verify.low_risk.trivial_max_lines` | `0` | A trivial-tier diff of at most this many changed lines, with no sensitive or data path, is low risk too. `0` = off. |

## `[review]`, `[pr]`, `[orchestrator]`, `[audit]`

| Key | Default | Purpose |
|---|---|---|
| `review.auto` | `true` | Start the reviews on their own when an implementor reports done. |
| `review.max_turns` | `40` | Turns each saw agent may take before Claude Code stops it (`maxTurns` in `agents/*.md`, kept in step at session start). `0` keeps each file's own value. |
| `pr.open` | `"ask"` | Opening a PR: `ask` first, or `auto`. **G** (a committed `workflow.toml` can only make it `ask`) |
| `pr.mode` | `"draft"` | Open a PR as a `draft` or `ready` for review. |
| `pr.autofix` | `false` | Let Claude Code's Auto-fix push fixes to the PR. **G** |
| `pr.required` | `true` | Commits on an unprotected branch that no PR covers: the Stop gate nudges "open a PR (pr.mode)" (at most twice a task, once per commit) and `saw task status` shows the line. **G** (a committed `workflow.toml` can only turn it on) |
| `pr.after_merge` | `"ask"` | A `git commit` or `git push` on a branch whose PR was merged or closed: `ask`, `deny` or `off`. The guard reads the PR state with `gh pr view` (cached in `.saw/pr-state.json` for 5 minutes, looked up afresh after a push) and points at `saw branch fresh <type>/<kebab>`. SessionStart and UserPromptSubmit say it once per session, and suggest `gh pr edit --base` for a stacked PR whose base merged. Without `gh`, or offline, the check is skipped with a note. **G** (a committed `workflow.toml` can go to `deny`, never `off`) |
| `orchestrator.require_plan_mode` | `true` | The orchestrator plans in plan mode first. **G** |
| `orchestrator.review_docs_first` | `true` | The orchestrator has the docs reviewed before any code. **G** |
| `orchestrator.max_usd` | `15` | Hard budget for one orchestrated batch, in dollars; lower is stricter, `0` is no cap. **G** |
| `audit.auditors` | `["appsec-review","dependency-audit-rules","web-quality-audit"]` | Skills to run; third-party ones must be pinned in `deps.lock.toml`. |
| `audit.triggers` | `["critical","hardening","audit"]` | Tiers or playbooks that trigger them. |
| `audit.token_budget` | `100000` | Budget per audit. |

## `[plan]`

| Key | Default | Purpose |
|---|---|---|
| `plan.max_usd` | `3` | Cap for the `saw plan` session, in dollars. |
| `plan.queue` | `"docs/plans/queue.md"` | File `saw plan` writes its `[proposed]` queue items to (was `autopilot.queue`). |

## `[knowledge]`, `[release]`, `[agents]`, `[logging]`, `[dashboard]`

| Key | Default | Purpose |
|---|---|---|
| `knowledge.store` | `"repo"` | `repo`, `vault` or `both`. |
| `knowledge.vault_path` | `""` | Absolute path to your central vault. **P** |
| `release.names` | `[]` | Extra names of yours for `saw sanitize`. **P** |
| `release.flow` | `"main"` | `main`: `saw release` runs on `main` and tags. `release-branch`: cut on `release/vX.Y.Z` or `hotfix/*`, tag `main` after the merge with `saw release tag`. |
| `agents.enabled` | `["claude"]` | Agents checked by `saw agents check`: `claude`, `codex`, `cursor`, `gemini`. |
| `logging.enabled` | `true` | Event log in `.saw/events.jsonl`. |
| `logging.level` | `"info"` | `debug`, `info`, `warn`. |
| `dashboard.panels` | all eight | `outcomes`, `first_pass_rate`, `findings_by_category`, `rework`, `cost_per_task`, `promotion_effect`, `adoption`, `events`. |
| `dashboard.port` | `4173` | `--serve` port on 127.0.0.1. |
| `dashboard.events_limit` | `50` | Events shown in the timeline. |
| `dashboard.output` | `".saw/dashboard.html"` | Static page path. |
| `dashboard.obsidian_note` | `""` | Also write the panels as Markdown here. |

## `[repo]`

| Key | Default | Purpose |
|---|---|---|
| `repo.enabled` | `false` | Allow `saw repo apply`. |
| `repo.merge.squash` / `merge_commit` / `rebase` | `true` / `false` / `false` | Allowed merge methods. |
| `repo.merge.delete_branch_on_merge` | `true` | |
| `repo.merge.auto_merge` | `false` | |
| `repo.protect.branch` | `"main"` | Protected branch. |
| `repo.protect.require_pr` | `true` | |
| `repo.protect.required_approvals` | `1` | |
| `repo.protect.required_checks` | `[]` | Status checks required before merge. |
| `repo.protect.block_force_push` | `true` | |
| `repo.security.secret_scanning` / `push_protection` / `dependabot_alerts` / `dependabot_fixes` | `true` | |
| `repo.labels` | `["tier:trivial", ...]` | Labels to create. |

## `[retro]`, `[evals]`, `[deps]`, `[safety]`

| Key | Default | Purpose |
|---|---|---|
| `retro.repeat_threshold` | `2` | Failing tasks before a proposal. |
| `retro.proposals_dir` | `"docs/proposals"` | Where proposals go. |
| `evals.baseline` | `"evals/baseline.json"` | Saved baseline. |
| `evals.max_token_increase` | `0.1` | Allowed token growth against the baseline. |
| `evals.runs` | `3` | Runs per case. |
| `deps.lock` | `"deps.lock.toml"` | Pin file. |
| `deps.allowed_licences` | MIT, Apache-2.0, BSD-2/3-Clause, ISC, CC-BY-4.0 | Licences `saw deps verify` accepts. |
| `safety.push` | `"never"` | `never`, `ask`, `allow`. **G** |
| `safety.destructive_approval` | `true` | Ask before destructive commands. **G** |
| `safety.deploy_approval` | `true` | Ask before deploys. **G** |
| `safety.no_secrets` | `true` | No reading `.env` files into the session (`.env.example` is fine). **G** |
| `safety.deny` | `["rm -rf","git push --force","git push -f","curl \| sh"]` | Denied commands; spellings are normalised. Project entries are added. The `rm -rf` entry is judged by `safety.rm_rf` instead. **G** |
| `safety.rm_rf` | `"target"` | Recursive deletes (`rm -rf`, `Remove-Item -Recurse`, `rd /s`, `rmdir /s`). `target`: denied for a root, home, the repo root or above, `.git`, the saw home, a bare `*` or `.*`, an unresolvable variable or anything outside the repo; allowed for untracked or gitignored paths, the temp dir and the repo's own worktrees; asks for tracked paths. `ask`: everything not denied asks. `deny`: every one is denied. The deny names the resolved path. **G** (a committed `workflow.toml` can only tighten it) |
| `safety.redact` | `true` | Deny hardcoded secrets in edits, and hide secrets in MCP tool output behind placeholders (replaces the `secrets-redactor` mod). **G** |

## Automation (v2 defaults)

`automation` sets the `auto` column as presets; a key set in the same layer wins, and from a committed `workflow.toml` the preset can't loosen a guarded key.

| Key | Default (`auto`) | `assisted` | Purpose |
|---|---|---|---|
| `automation` | `"auto"` | | `auto`, `assisted` (v1's soft defaults) or `manual` (also `routing.auto = "off"`). `SAW_AUTOMATION` moves the built-in default. |
| `routing.auto` | `"start"` | `"open"` | `start`: a code prompt opens a full task from the rules classifier (silent on questions, chat and plan mode) and fast-forwards first. |
| `branch.types` | `feat fix hotfix plan docs refactor test chore ci perf build revert release` | same | Prefixes a branch name may use. `saw sync` writes them into the global CLAUDE.md between `<!-- saw:branch-types -->` markers (global layer only). |
| `branch.enforce_names` | `true` | `false` | Guard denies creating or pushing a branch whose name isn't `<type>/<description>`. The default branch (`main`, `master`, a literal `branch.base`) is exempt. |
| `branch.base`, `repo.protect.branch` | `"auto"` | `"main"` | `auto`: `gh repo view`, then `origin/HEAD`, then `main`, then `master`; cached in `.saw/base.json` for a day. |
| `branch.fast_forward` | `true` | `false` | Fetch and fast-forward at task start when the tree is clean; never rebases. |
| `routing.mode`, `tdd.mode`, `trail.mode`, `tokens.mode`, `style.mode` | `"soft"` | `"soft"` | Nudges only (plan 15 Part I). Set one `hard` in your own layer to enforce it; `trail.mode = "hard"` denies raw grep, rg, cat, `sed -n` and head on source until a trail call has run in the task. |
| `verify.mode` | `"hard"` | `"soft"` | No commit, push or PR until the task is Verified. The one mode `auto` makes hard. |
| `context.suggest_compact_at`, `context.force_at` | `[0.7]`, `0.9` | `[0.5, 0.7]`, `0` | Suggest `/compact` at 70% of the window; hold edits at 90% until you compact or run `saw context continue`. |
| `verify.require_review_evidence` | `"signed"` | `"off"` | `signed`: only a reviewer subagent's verdict, signed by the SubagentStop hook (`.saw/signed-reviews.jsonl`, HMAC with the machine's review key), passes a review check, and only for the tree it reviewed (the git tree of HEAD plus every change, so committing the reviewed change keeps it valid and any later edit makes it stale); the main session's `saw task record code_review` is refused. **G** |
| `verify.max_review_rounds` | `2` | `0` (no cap) | Signed verdicts a reviewer may give on one task without a pass. A hard stop: at the cap the guard denies launching that reviewer again and denies commit and push, a later verdict isn't recorded, and the agent asks you one question. You decide, in your own terminal: another round (`saw task reopen <check>`) or accept it (`saw task waive <check>`). Only you can reopen or waive. Set your own cap with `saw config set verify.max_review_rounds <n>` in `~/.saw/config.toml` or `workflow.local.toml`; a committed `workflow.toml` can raise it or turn it off (`0`), never lower it. |
| `verify.stop_block_cap` | `3` | `0` | Stop blocks in a row before Claude Code lets the agent stop; `saw sync` writes `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` (0 leaves Claude Code's default, and a value you set by hand is kept). |
| `autonomy.actions.commit`, `autonomy.actions.push`, `safety.push` | `"allow"` | v1 levels | Commit and push without asking, only to a convention-named branch that isn't the base; force, `+refspec` and `--mirror` are denied, tags and branch deletes ask. `saw sync` writes the Claude Code rules: allow `git commit`/`git push`, ask `gh pr create`, deny force-push, merge and publish (tracked in `.saw/permission-rules.json`). **G** |
| `models.roles.implementer.<tier>`, `models.roles.reviewer.<tier>`, `models.roles.second_opinion.critical` | mid/mid/strong/strong; strong for every reviewer; mid | v1 roles | D28 pairing: the stronger model goes where mistakes cost most. |
| `budgets.task.<tier>`, `budgets.daily_usd`, `budgets.max_turns` | 1/5/15/30, 50, 200 | 0 (no cap) | Caps for headless runs. |
| `features.insights` | `true` | same | Sets `features.retro`, `features.metrics` and `features.audit`. |
| `features.context` | `true` | same | Sets `features.style_hook`, `features.compact_nudge` and `features.budgets`. |
| `features.recommend` | `true` | same | Also sets `features.skill_finder`. |
| `pipeline.stages` | `["grill","skills","docs"]` | same | Optional task stages; each sets the old toggle (`grilling`, `task_skills`, `docs_step`). |
| `features.obsidian`, `features.about_me` | `false` | `true` | Opt-in under `auto`: these move out to mods. `features.advisor` is off under every preset. |

Commands added with it:

| Command | What it does |
|---|---|
| `saw task reclassify --tier <t> --playbook <p>` | Fixes the tier or playbook of a task opened from the prompt, once per task. |
| `saw task waive <review> --reason "<why>"` | **Owner only.** Skips one review (`code_review`, `security_review`, `scope_review`, `data_review`, `port_review`) on the open task. The record is signed with the review key (`.saw/review-waivers.jsonl`), so a hand-written line doesn't count, and the guard denies the command to the agent: run it yourself in your own terminal. The waiver and reason show in `saw task status` and `saw task report`. To change reviews for every task instead, set `verify.max_review_rounds` or `verify.require_review_evidence` in `~/.saw/config.toml` or `workflow.local.toml`. |
| `saw task start ... --port-from <repo>` | Names the source repo the work ports from; adds `port-reviewer` to the reviewers. |
| `saw doctor` (plugin version) | Warns when the installed plugin snapshot differs from its marketplace source or from this `saw`, with the fix: `claude plugin marketplace update sams-agentic-workflow`, then `claude plugin update`, then restart. Session start says the same once. |
| `saw doctor --fix [--untrack]` | `--fix` repairs `.gitignore`; with `--untrack` (ask the user first) it also runs `git rm -r --cached .saw`. |
| `saw migrate [--dry-run] [--global]` | Rewrites merged settings in `workflow.toml` and `workflow.local.toml` (`--global`: only `~/.saw/config.toml` and the retired mods in Claude Code's settings): agreeing `retro`/`metrics`/`audit` become `features.insights`, `style_hook`/`compact_nudge`/`budgets` become `features.context`, `skill_finder` folds into `features.recommend`, and `grilling`/`task_skills`/`docs_step` become `pipeline.stages`. Groups that disagree are kept and named. Removed settings are rewritten: `[review_session]`, `[sessions]` and `[autopilot]` go (`autopilot.queue` becomes `plan.queue`, `require_review_evidence = "review_session"` becomes `signed`). `--global` also disables the plugins folded into saw (guardrail-hook, pre-pr-gate, context-guard, secrets-redactor) and the dropped ones (trail-nudge, context-saver, render) in `~/.claude/settings.json`, and carries their settings across. Each file is backed up to `<file>.bak-<time>` first. Deprecated settings (`features.implementer`) are named, not rewritten. Comments survive. |

Reviewer agents (`agents/`): `code-reviewer`, `security-reviewer` (OWASP Top 10:2025, plus ASI01–05 when prompts, tools or agents change), `scope-reviewer`, `data-reviewer` and `port-reviewer`. Each is read-only (Read, Grep, Glob, Bash for tests; Edit and Write disallowed), runs the relevant tests, and ends with a JSON verdict `{verdict, findings:[{severity, confidence, file, line, evidence}]}`; findings under 80 confidence are dropped.

Removed in 2.0 (plan 15 stage 1): `saw split`, `saw autopilot`, `saw review-session`, `[review_session]`, `[sessions]` and `[autopilot]`. Deprecated (they print a notice): `saw next`, `saw plan`, `saw start`, `saw roadmap` and the implementer agent.

Environment variables: `SAW_HOME` (moves `~/.saw`), `SAW_NO_PLUGIN` (skip plugin steps in bootstrap and doctor), `CLAUDE_CONFIG_DIR` (where bootstrap writes instead of `~/.claude`).

## Org module: `[org]`

The org kernel ([plan 01](plans/v2/01-org-kernel.md)). With `org.enabled = false` (the default) and `SAW_ROLE` unset, every code path is v1's.

| Key | Default | What it does |
|---|---|---|
| `org.enabled` | `false` | Each new task is written as a work item: `task.process` (from `org.default_process`) and `task.role` (`solo`). |
| `org.business` | `""` | The business this project belongs to (`^[a-z][a-z0-9-]{0,63}$`). Its `~/.saw/businesses/<id>/business.toml` is a layer between global and project, but only when that file's `projects` lists this project's path; otherwise it's ignored with a warning. `saw explain` shows the business row. |
| `org.default_team` | `""` | The team new work items go to, recorded as `task.team`. Empty: none. |
| `org.default_process` | `"sdlc-v1"` | The process new work items follow. `sdlc-v1` (built in, `packages/org/templates/processes/`) is the v1 tier paths. |

Identity: `SAW_ROLE=<id>` in the environment of the Claude Code process (read by the guard hook, not from the command) applies that role's grants. A role's `autonomy.*` levels and `paths.write` globs intersect with the settings layers and can only tighten them: a role granting `push: auto` under `autonomy.actions.push = "ask"` resolves to `ask`. Globs that leave the project are dropped, and `[safety]` deny rules and the settings-file edit guard still apply: a role can add a denial but never lift one. An unknown `SAW_ROLE`, or one with a role file that fails to parse in any scope, denies anything that changes files. A shell write under a role with a restricted `paths.write` asks. `paths.read` is parsed but not enforced yet. Role, team and process files over 64 KB, or with unknown or prototype keys, or whose `id` doesn't match the file name, are rejected; a process has at most 100 stages. Schemas: `packages/org/schema/role.schema.json`, `team.schema.json`, `process.schema.json`. The org is an opt-in module (ADR 0005): `saw org enable` turns it on; with it off, a set `SAW_ROLE` denies file changes.

## Org module: `[bus]` and `[board]`

The message bus and work board ([plan 02](plans/v2/02-bus-and-board.md), [ADR 0003](decisions/0003-saw-org-orphan-branch.md)). Everything lives in `.saw/org/` (gitignored): one JSON file per item under `board/`, one append-only JSONL file per thread under `threads/`. Schemas: `schema/item.schema.json`, `schema/message.schema.json`.

| Key | Default | What it does |
|---|---|---|
| `bus.transport` | `"fs"` | `fs`: local only. `git`: `saw bus sync` exchanges `.saw/org/` with `origin` on `bus.branch`. `github`: a mirror on issues, refused unless `features.bus_github` is on. |
| `bus.branch` | `"saw-org"` | The orphan branch the git transport commits to. Refused when it is `main`, `master`, the base branch or the checked-out branch, or when its tip (local or on `origin`) holds anything besides `board/`, `threads/` and `pruned.json`. |
| `bus.retention_days` | `90` | Threads whose items are all `done` are pruned this many days after the item's last change. `0` keeps them forever. Threads with no item are never pruned. |
| `board.lease_minutes` | `30` | How long a claim lasts. Past it, the item is `ready` again for anyone. |
| `features.bus_github` | `false` | Allows `bus.transport = "github"`. |
| `autonomy.actions.bus_post` | `"ask"` | Posting to the github mirror: `allow` posts on every sync, `ask` and `propose` only with `saw bus sync --post` (which saw guard asks you about), `never` holds it. |

`saw bus sync` refuses `--set` of a `safety.`, `autonomy.`, `features.` or `bus.` key, and saw guard asks about one, as it does about a `SAW_ROLE=`/`CLAUDECODE=` prefix on `saw board|msg|bus|org`.

## Org module: dispatcher and runners

| Key | Default | What it does |
|---|---|---|
| `org.max_concurrent` | `3` | The most agent runs at once. |
| `org.tick_seconds` | `60` | Seconds between passes in `saw org run`. |
| `org.max_retries` | `2` | Crashed runs of one item before it is blocked and escalated. |
| `sdlc.max_rework` | `3` | Times verify or review may send an item back to build (`saw board rework`) before it escalates to you. |
| `org.budget_usd` | `0` | The business's daily spend cap across roles, in USD. `0`: none. Roles cap themselves with `budget.usd_per_day`, teams with `budget_usd` in `teams/<id>.toml`. |
| `runners.default` | `"worktree"` | The runner for a role whose file names none: `worktree` (headless `claude -p` in `.saw/worktrees/<item>` on branch `saw-org/<item>`), `session` (headless in this checkout) or `subagent` (queued in `.saw/org/subagents.json` for the current session). |
| `runners.<id>.enabled` | `true` | A disabled runner is never picked; its roles show `runner <id> unavailable`. |

A role file may also set `runner` and `max_concurrent`. Every run gets `SAW_ROLE` and `SAW_ITEM`, so the role's guard rules (plan 01) apply. Spend is recorded per run in `.saw/org/ledger.jsonl`.

Pushing the git transport uses the stricter of `safety.push` and `autonomy.actions.push` (both `never` by default: sync commits to the local `saw-org` branch and holds the push). Item states: `ready`, `claimed`, `blocked`, `waiting_human`, `done`, `cancelled`; the transition table is `TRANSITIONS` in `cli/src/org/board.ts`. A secret in a message body (the patterns of `saw sanitize`, plus JWTs and URLs with credentials) refuses the send. Who acts: `SAW_ROLE` when set (`--as` and `--from` can't name another role); inside Claude Code without `SAW_ROLE`, `solo` (`--as` and `--from` can name only `solo`); otherwise `--as`/`--from`, else `human`. Bus and board events (`bus.*`, `board.*` in `.saw/events.jsonl`) are counted in each task's metric line as `bus`.

