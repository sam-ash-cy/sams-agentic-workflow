# Plan 15: one simple, automatic lifecycle driven by skills and buttons

- Status: **proposed**
- Date: 2026-12-09
- Decision record: [ADR 0006](../../decisions/0006-simplified-lifecycle.md)
- Scope: 2.0.0, replacing the remaining orchestration and setup parts of plans 10 to 12

## Context

The 2.0.0 release branch (`origin/release/v2.0.0`, 2.0.0-beta.4, tip 2b81f31) has grown wide: about 60 CLI commands, 5 skills, 9 agents, 12 hooks, 10 mods and roughly 150 settings. Most of it is advisory, several paths overlap (autopilot, split, plan, review_session, the implementer agent, the org dispatcher), and nothing joins the stages up.

The owner wants one fluid path for every task, in this order:

1. register
2. plan and orchestrate
3. implement
4. auto-review
5. checks
6. PR, with an optional auto-fix
7. repeat per batch unit

Every stage can be started from a skill or a mod button. Setup gets simpler at both the global and the project layer, and the user can override anything.

This plan has two parts:
- **Part A:** the feature inventory, with a verdict on each item for you to review one by one.
- **Parts B to H:** the spec for what to add or overhaul.

**Decisions already taken**
- **Org module:** `packages/org` stays a separate opt-in plugin (ADR 0005). The core orchestrator does not depend on it. It uses its own small file protocol (Part D), shaped like `schema/message.schema.json` so org can adopt it later.
- **Mods:** keep `prompt-band`, `dashboard-pane` and `workflow-pane`, all installed by default.
  - Fold `guardrail-hook`, `pre-pr-gate`, `context-guard` and `secrets-redactor` into the core guard as settings.
  - Drop `trail-nudge`, `context-saver` and `render`.
- **Implementors:** chosen by size (`orchestrator.implementors = "auto"`). Small units run as subagents; larger units run as sessions in worktrees.
- **Deprecated features:** decided item by item (Part A.7).

- **Names:** the setup skills are `/setup-global` and `/setup-project`. That avoids the clash with your global `project-setup` skill, which stays as it is.
- **A.7 recommendations:** approved as written.
- **Native first** (Part N): where Claude Code already has a feature, saw uses it and forces its use through hooks and skills. saw adds only the gate and evidence on top, never its own copy.

**Base branch.** All work branches off `origin/release/v2.0.0`. The local checkout (`feat/v2-bus-and-board`, staged edits) is 17 commits behind and its work already merged in #105. Leave it untouched until you decide what to do with it.

---

## Part N. Native first: use Claude Code's own features, and force them

| Need | Native feature to use | What saw adds | What saw drops or doesn't build |
|---|---|---|---|
| Plan mode before orchestrating | `EnterPlanMode` / `ExitPlanMode` | The guard reads the hook's `permission_mode`. While a batch is `planning`, it denies source edits outside plan mode. The plan, the ADR drafts and the arch review all live in the plan file. A PostToolUse `ExitPlanMode` hook records the approval, and the ADRs are written after it | Its own plan-approval flow (the `saw plan` headless session) |
| Question sheets (register task, setup, docs) | `AskUserQuestion` (multi-question, multi-select) | The question list as JSON from `saw … --json` | Its own prompts and interview text |
| Subagent implementors | `Agent` tool with `isolation: "worktree"` | The `/implementor` agent definition (tools, model) and the report schema checked at SubagentStop | Its own `git worktree add` for implementors. The guard redirects a manual worktree in a batch to native isolation |
| Session implementors | Desktop app sessions (`start_session` with a worktree, `SendMessage`, side-session notes). In the CLI: fall back to subagents (an interactive `claude` started from Bash would hang) | Batch state for the gates | The custom message bus for core. `saw batch` holds **state only** (units, branch, review, check and PR status), not a message transport |
| Orchestrator ↔ implementor messages | `SendMessage` between sessions; a subagent's final report | A required report shape (Part D message kinds) checked by the hooks | Its own message files and inbox |
| Parallel reviews | `Agent` tool running saw's reviewer subagents in parallel. These are plain native subagent definitions, so the signed verdict at SubagentStop stays | `saw review start` names the set and the diff range | A separate review runner |
| Review on request | Native `/code-review` and `/security-review` can run, and `/start-review-process` offers them. Only saw's signed reviewers count as the gate evidence | The signed evidence rule | — |
| PR auto-fix | Desktop app Auto-fix (`ccd_pr` monitor), or `/steward` typed by the user | The `pr.autofix` setting offers it after the PR opens. Fix pushes still pass the guard and need fresh signed reviews | Its own CI-fix loop (plan 12's fix cap) |
| Task progress list | Native task list (`update_plan` / Task tools) | Nothing. The saw task is the gate record, not a todo list | Its own todo tracking |
| Handoff and compact | `/compact`, `/clear`, desktop `hand_off_to_session` | The Handoff button fills the native command with saw's keep-list (task, step, findings) | `.claude/handoff.md` writing by `$.model.fork` (kept only as a CLI fallback) |
| Ask, deny and permission prompts | Native `permissions.ask/deny` rules (`saw sync` already writes some) | Rules are the first layer. The guard stays the real check for anything a rule can be dodged around (`git push -f`, `--force-with-lease`, a quoted command), and for tier, verified state and signed evidence. The guard also returns a native `ask` for owner overrides (Part G) | Nothing safety-related. Only purely cosmetic duplicates are removed |
| Settings UI for mods | Plugin `userConfig` in `/config` | — | — |
| Status line, context % | Native status line plus the prompt-band line | — | — |

**Rule for every skill:**
- If a native tool exists, the skill must call it.
- Hooks enforce this where they can see the call: deny the custom path and say which native tool to use.
- Where the native tool exists only in the desktop app (`start_session`, Auto-fix), the skill falls back to the CLI equivalent and says so.

---

## Part A. Feature inventory and verdicts

Verdicts: **Keep**, **Tweak**, **Overhaul**, **Fold** (merge into something else), **Drop**, **New**.

### A.1 Entry points: skills and slash commands

| Today | Verdict | 2.0.0 |
|---|---|---|
| `router` skill (tier and playbook) | Overhaul | Becomes the inside of `/register-task`. It still classifies the tier, and now also suggests registering. Fix §3, which still describes the review_session mode |
| `workflow-setup` (`/workflow-setup`, `full`) | Fold | Split into `/setup-global` and `/setup-project`. Keep `/workflow-setup` as an alias for one release |
| `saw-settings` | Fold | Becomes the "change one setting" path inside both setup skills |
| `about-me` | Keep | Offered as one step of `/global-setup` |
| `retro-promote` | Keep | No button |
| — | New | `/register-task`, `/planner-and-orchestrator`, `/implementor`, `/start-review-process`, `/docs-setup-or-review`, `/clean-up-project`, `/setup-tests-and-workflows` |
| Global `~/.claude/skills/project-setup` | Keep | No clash any more. `/setup-project` can offer to run it for the Claude Code side (permissions, formatter hooks) |
| `prompts/*.md` (paste prompts) | Drop | Replaced by the skills and buttons; keep `plan.md` and `assignment.md` only if still used |

### A.2 CLI (`cli/src/main.ts`)

| Group | Verdict | Notes |
|---|---|---|
| `init`, `init --upgrade`, `init --workspace`, `uninstall`, `doctor`, `sync`, `migrate` | Keep | `migrate` must rewrite every removed key (A.7) |
| `config show/get/set/unset`, `explain`, `profile` | Tweak | Add `saw config conflicts` (Part C.2) |
| `docs status/refresh` | Tweak | Also covers `CLAUDE.md` and `AGENTS.md`, and adds the question sheet (C.5) |
| `start`, `roadmap`, `roadmap approve`, `next` | Fold | `saw next` becomes `saw task register --from-roadmap` |
| `task start/status/record/report/pr-body/retier/reclassify/end/accept`, `run`, `resume`, `outline` | Keep | Plus `task register` (C.1). `task start` must stop silently overwriting an open task |
| `task adhoc` | Decide (A.7) | |
| `task waive/reopen` (owner terminal only) | Tweak | Also accept a typed-prompt form (Part G) |
| `review-session *` | Drop (A.7) | |
| New `saw review start` | New | Prints the reviewer set for the task's diff (C.4) |
| New `saw batch …` | New | Orchestrator state (Part D) |
| New `saw pr open` | New | Draft or ready, per settings (C.6) |
| New `saw ci plan/apply` | New | From plan 12; backs `/setup-tests-and-workflows` |
| `dashboard`, `adoption`, `retro`, `eval` | Keep | |
| `vault sync`, `memory lint`, `lint-context` | Keep | |
| `about-me`, `recommend`, `skills find` | Keep | |
| `deps *`, `release *`, `sanitize` | Keep | |
| `repo plan/apply` | Fold | Into `/setup-tests-and-workflows` |
| `plan "<goal>"`, `autopilot`, `split` | Decide (A.7) | |
| `org`, `role`, `team`, `process`, `board`, `msg`, `bus` | Keep, separate | Only with the `saw-org` plugin. Fix: add `saw-org` to `marketplace.json` |
| `api …`, `style` | Keep | |

### A.3 Agents (`agents/`)

| Agent | Verdict |
|---|---|
| code-, security-, scope-, data-, port-reviewer | Keep. Launched together by `/start-review-process` |
| arch-reviewer | Keep. It now also reviews the orchestrator's plan and ADRs before approval (enforced) |
| researcher, ui-verifier | Keep |
| implementer | Overhaul. This becomes the **subagent form of `/implementor`**: worktree only, same report protocol |
| New `cleanup-auditor` (read-only) | New. Used by `/clean-up-project` |

### A.4 Hooks (`hooks/hooks.json`)

| Hook | Verdict |
|---|---|
| PreToolUse `guard` | Tweak. Absorbs `guardrail-hook`, `pre-pr-gate` and the secrets block. Every deny names the setting and the user's override |
| PreToolUse/PostToolUse `session-hook` | Tweak. Drop the review_session PR hold |
| PostToolUse `format-hook`, PostToolUseFailure, PreCompact, SessionStart | Keep |
| Stop `gate` | Tweak. In an orchestrated batch, the Stop gate on an implementor asks for a report to the orchestrator, not for reviews |
| Stop `style-check` | Keep, soft by default |
| SubagentStart/Stop | Keep. Also collect implementor-subagent reports into the batch |
| UserPromptSubmit `context` | Overhaul. Suggest registering a task, with a button-friendly line. Parse the owner override prefixes (Part G). Absorb the `context-guard` thresholds |

### A.5 Mods

| Mod | Verdict |
|---|---|
| prompt-band | Overhaul (Part E) |
| dashboard-pane | Keep, default. Its Settings tab shows layer conflicts |
| workflow-pane | Keep, now default. Also shows the batch: units, state, reviews, PRs |
| guardrail-hook, pre-pr-gate | Fold into the guard (`branch.enforce_names`, `pre_pr.skills` already exist) |
| context-guard | Fold into `context.handoff_at` / `context.force_at` in the core hook |
| secrets-redactor | Fold: redaction and the hardcoded-secret block become `safety.redact` in the core |
| trail-nudge, context-saver, render | Drop (Trail is enforced by `trail.mode`) |

### A.6 Settings

Settings are verdicted by group. Key changes:
- **Drop:**
  - `review_session.*`
  - `features.implementer`
  - `autopilot.*` (if removed)
  - `plan.max_usd` (if removed)
  - `sessions.*` (replaced by `orchestrator.*`)
- **Add:**
  - `orchestrator.*`
  - `review.auto`
  - `pr.*`
  - `task.register`
  - `safety.redact`
  - `context.force_at`
- **Keep, with a better override message:**
  - `routing.*`
  - `verify.*`
  - `tdd.*`
  - `trail.*`
  - `tokens/budgets.*`
  - `autonomy.*`
  - `safety.*`
  - `branch.*`
- **Fix in your own configs:** remove `review_session.enabled = true` from both `~/.saw/config.toml` and `workflow.toml`. `saw migrate` must rewrite it, not just name it.

### A.7 Deprecated or overlapping: please tick each

| Item | Recommendation | Why |
|---|---|---|
| `review_session` (setting and `saw review-session`) | **Remove** | Signed reviewer subagents replace it. It still blocks `gh pr create` |
| `agents/implementer.md` and `features.implementer` | **Replace** | Becomes the `/implementor` subagent form |
| `saw split` | **Remove** | The orchestrator does this |
| `saw autopilot` | **Remove** | The orchestrator runs batches in the open; the README already plans its removal |
| `saw plan "<goal>"` (headless docs session) | **Fold** | Becomes the orchestrator's optional headless mode, or remove |
| `saw task adhoc` | **Keep** | It is the trivial lane of `/register-task`. Hide it from the docs |
| `saw start` / `roadmap` / `next` | **Fold** | Into `/register-task` and `/docs-setup-or-review` |
| `[sessions] new_per` handoff gate | **Remove** | The orchestrator owns session boundaries |

---

## Part B. The lifecycle (the spec for every task)

```
register → (plan + orchestrate) → implement → auto-review → checks → PR (+ optional autofix)
              ↑ once per task               └──────── repeated per batch unit ────────┘
```

**1. Register.**
- **Three ways in:**
  - the AI suggests it (UserPromptSubmit line plus a "Register task" button);
  - the user forces it (`/register-task`, or the button);
  - `task.register = "auto"` registers without asking.
- **Output:** `docs/features/<slug>.md` with the goal, acceptance criteria, files in scope, tier and playbook. It also writes `.saw/task.json`.
- **Questions:** a question sheet asks only for what is missing: goal, done-when, out of scope, constraints and risk.

**2. Plan and orchestrate** (tiers standard and up, or on request).
- `/planner-and-orchestrator` requires plan mode and prompts the user to enter it.
- In plan mode it can write only the plan file. The ADR drafts and the batch table go **in that plan file**, and the read-only arch-reviewer reviews it there, **before** `ExitPlanMode`.
- It splits the work into units (one worktree and one branch each), shown as a batch table.
- It continues only after `ExitPlanMode` approval. A PostToolUse `ExitPlanMode` hook records the approval. Then the first step writes the ADRs to `docs/decisions/` and the plan doc to `docs/plans/`.

**3. Implement.** Each unit runs `/implementor`, as a session or a subagent per `orchestrator.implementors`. It works only in its own worktree and reports through the protocol (Part D).

**4. Review.** When a unit reports `done`, the orchestrator runs `/start-review-process` **scoped to that unit's worktree and branch diff only**. Reviewers run in parallel. Findings go back to the implementor, up to `verify.max_review_rounds`.
- **Model-driven, not hook-driven.** Hooks can't start subagents (ADR 0002). `review.auto` makes the hooks tell the model to start the reviews. The Stop gate holds while a `done` unit has no reviews, up to `verify.stop_block_cap`. The real gate is the commit, push and PR guard, which needs signed verdicts.
- **Batch integration review** (ADR 0002). Once every unit has merged into the batch branch, one more review set runs on the combined diff before the batch PR.

**5. Checks.** These run only after the reviews pass, only in that worktree: `saw run` for the tier's checks, then `saw task status` must say Verified.

**6. PR.**
- `pr.open = ask | auto`, and `pr.mode = draft | ready`.
- `pr.autofix = false` by default. When on, the orchestrator offers the app's Auto-fix on the PR, or asks the user to type `/steward`, which only the user can start. Both run inside a saw-guarded session. Every fix commit changes the tree hash, so the push guard needs fresh signed reviews of the fix (the low-risk lane applies to docs-only fixes). Stage 4 has a test proving the push gate fires on a fix commit. Any route that skips the guard is not offered. It never merges.

**7. Repeat** for each unit; units run in parallel up to `orchestrator.max_parallel`. The orchestrator posts a batch summary at the end.

Without the orchestrator (a single-unit task), steps 3 to 6 run in the current session in the same order. `review.auto = true` starts the reviews when the implementor declares done.

---

## Part C. Skill specs

Each skill is a thin `skills/<name>/SKILL.md` over a `saw` command, so buttons, skills and the CLI share one code path.

### C.1 `/register-task`, backed by `saw task register`
- **Reuses:**
  - `startTask` (`cli/src/task.ts`)
  - the `saw next` spec writer
  - `auto-route.ts` to propose the tier and playbook
  - `features/_template.md`
- **Flags:** `--goal`, `--accept…`, `--tier`, `--playbook`, `--from-roadmap`, `--force` (replace the open task after confirming). `--json` gives the question-sheet schema, so the skill can show one `AskUserQuestion` round.
- **Fix:** refuse to overwrite an open task without `--force`.

### C.2 `/setup-global`
- **First run:** bootstrap, `~/.saw/config.toml`, a profile, the default mods, Trail, about-me.
- **Already set up:** show the current global settings grouped, with **blockers first** (every `[BLOCKS]` key: `routing.mode`, `verify.mode`, `tdd.mode`, `trail.mode`, `tokens.mode`, `verify.max_review_rounds`, `branch.enforce_names`, `safety.*`, `autonomy.actions.*`, `context.force_at`). Then ask what to change, using multi-select per group.
- **Reuses:** `saw config show --layers --json`, `writeSetting`, `saw profile`.

### C.3 `/setup-project`
- **Picking the folder:** asks for it (current folder by default; offers `saw projects list`).
- **Then:**
  - runs `saw init` if needed;
  - lists every project-layer setting with a recommendation each (stack-aware: checks.* commands, project.type, critical_paths, pre_pr.skills);
  - runs **`saw config conflicts`**, a new command listing every key where the project or local layer differs from global, plus ignored loosenings, and offers to fix global or project.
- Ends by offering `/docs-setup-or-review` and `/setup-tests-and-workflows`.

### C.4 `/start-review-process`, backed by `saw review start [--checkout <wt>] [--json]`
- **Output:** the reviewers from `selectReviewers` (`cli/src/signed-review.ts`), the exact diff range (the task base to the worktree tree), and the prompt for each. The skill launches them in parallel (code, security, scope, data, port as needed).
- **Fix:** the reviewer prompts say "diff against the base branch", but selection uses `taskDiff`. Make both use the task diff of the named checkout.
- **Button:** works manually at any time; the orchestrator calls the same thing automatically.

### C.5 `/docs-setup-or-review`
- **Extends `saw docs status`:**
  - `CLAUDE.md` and `AGENTS.md` count as blank-detectable;
  - adds a **question sheet** (project goal, users, non-goals, stack decisions, roadmap milestones, conventions);
  - writes `docs/index`, ADRs (`decisions/`), `roadmap`, `conventions`, and a short project `CLAUDE.md` / `AGENTS.md` under `context.*_max_lines`.
- **Review mode:** if the docs are filled, it reviews them for drift against the code (`living_docs`).
- Suggests global `CLAUDE.md` changes as a diff, applied only on yes (`autonomy.actions.edit_global`).

### C.6 PR step, backed by `saw pr open`
- Uses `saw task pr-body` and respects `pr.mode` and `autonomy.actions.open_pr`. Today there is no draft or ready setting and no autofix.
- **Settings:** `pr.open` (ask / auto), `pr.mode` (draft / ready), `pr.autofix` (default false). Settable globally and per project.

### C.7 `/clean-up-project`
- A read-only `cleanup-auditor` pass covering:
  - folder structure;
  - naming vs conventions;
  - dead code and unused files and dependencies;
  - comment quality;
  - architecture smells;
  - whether tests and checks pass.
- Writes a prioritised proposal (`docs/proposals/cleanup-<date>.md`). The user then ticks items, and the approved ones become registered tasks, so they go through the normal lifecycle.
- **Reuses:** `simplify`, `tech-debt` and `code-review` skills, `saw run`.

### C.8 `/setup-tests-and-workflows`, backed by `saw ci plan/apply` (plan 12 scope)
- Detects the stack.
- Proposes the test, lint, typecheck and format commands (`checks.*`), a unit-test scaffold if none exists, and `.github/workflows/ci.yml` running them on PRs.
- Can add repo protections (`saw repo plan/apply`).
- Writes only after you approve the diff.

### C.9 `/planner-and-orchestrator` and C.10 `/implementor`: see Part D.

---

## Part D. Orchestrator ↔ implementor protocol (core, no org dependency)

**Transport is native** (Part N):
- Sessions talk through `SendMessage` and side-session notes.
- Subagents return their records in their final report.
- In the CLI without the app, session implementors fall back to subagents. Starting an interactive `claude` from Bash would hang.

**Each unit is a saw task** (arch review). `Agent` with `isolation: "worktree"` gives an auto-named branch and a checkout with no `.saw/task.json`. Signing, `saw task status` and the stale-task check all need a task. The implementor's first action is therefore `saw batch claim <unit>`, which does three things:
- renames the branch to the convention name (`<type>/<batch>-<unit>`);
- writes the unit's task (tier, playbook, acceptance criteria, base);
- records the worktree in the batch.

The guard denies edits in a batch worktree until the unit is claimed.

**State only** lives in `.saw/batch/<batch-id>.json` in the orchestrator's checkout: units, dependencies, state, worktree, branch, review, check and PR status, and the last report of each kind. `saw batch create|status|update` writes it with locking. The SubagentStop and Stop hooks update it from the reports. Field names follow `message.schema.json`.

**Settings**
- `orchestrator.implementors = auto | session | subagent`.
- `orchestrator.session_threshold`: units estimated at complex tier, or touching more than N files, become sessions.
- `orchestrator.max_parallel = 3`.
- `orchestrator.require_plan_mode = true`.
- `orchestrator.review_docs_first = true`.

**Implementor → orchestrator messages**
1. `ack`: the plan understood, with the unit's own acceptance criteria restated.
2. `question` / `blocked`: blocking questions, so a unit never guesses on scope. The orchestrator answers, or escalates to the user.
3. `progress`: checkpoint per acceptance criterion, with files touched. This lets the orchestrator spot scope drift early.
4. `decision`: any design choice not in the plan, so the orchestrator can veto it or record an ADR.
5. `cross-unit`: "I need to change a file owned by unit X". The orchestrator serialises or reassigns.
6. `done`: diff summary, tests added, accept:n evidence, known risks, suggested review focus (feeds the reviewer prompts).
7. `learning`: a non-obvious finding, which becomes a `trail note` candidate.

**Orchestrator → implementor messages**
- `assign`: unit spec, files in scope, worktree, checks.
- `answer`
- `review-findings`: the signed reviewer output to fix.
- `rebase-needed`: when a sibling unit merges.
- `stop`

**Rules**
- Implementors never review their own work and never open PRs. The orchestrator does both, per settings.
- **Subagent reports are enforced.** SubagentStop reads `last_assistant_message`, and a report missing its required kind (for example `done` with no `accept:n` evidence) is bounced back.
- **Session reports are advisory.** A `SendMessage` report can be seen only by parsing the transcript, and the Stop bounce gives up after `verify.stop_block_cap`. For sessions, the real gate is the commit, push and PR guard (Verified plus signed reviews).
- **Cost cap.** Each batch has a hard budget (`orchestrator.max_usd`), even when `tokens.mode` is soft, because automatic reviews multiply: up to 5 reviewers × 2 rounds × the number of units. Reviewers come only from `selectReviewers`, never all five by default.
- **Hook matchers.** `hooks.json` adds `ExitPlanMode`, `EnterWorktree`, `Agent` and `SendMessage` to the PreToolUse matcher, and adds a PostToolUse `ExitPlanMode` hook. `permission_mode` is already read (context.ts:56).

---

## Part E. Mod buttons (prompt-band overhaul)

Row 1, the workflow:
- **Register task**
- **Plan & orchestrate**
- **Implement**
- **Start review**
- **Open PR**

Row 2, setup and upkeep (collapsible):
- **Setup global**
- **Setup project**
- **Docs**
- **Tests & CI**
- **Clean up**

Kept:
- **Improve prompt**
- **Handoff**

Status line, kept and improved: `task <tier·playbook·label> · batch n/m · ctx N% · $task · $session`.

**Dropped buttons:** Plan before coding, Review my changes, Pre-ship checks (including the trail check text), Compact. Compact is still suggested at `context.suggest_compact_at`.

**Button behaviour**
- Buttons are text-fill entries in the `fixed` map (`mods/prompt-band/hooks/register.tsx` L215 and L280-290). Each fills the matching slash command, so the user sees it and can edit it before sending.
- Context-aware visibility:
  - Start review only with a diff;
  - Open PR only when Verified;
  - Implement only with an open task.

**Install.** Bootstrap installs `prompt-band`, `dashboard-pane` and `workflow-pane` (`DEFAULT_MODS` in `cli/src/mods.ts:46`). Fix `workflow-setup`'s `CLAUDE_CODE_PLUGIN_DIRS` path to match.

---

## Part F. Settings summary (new and changed)

```toml
[task]          register = "suggest"   # off | suggest | auto
[orchestrator]  implementors = "auto"; session_threshold = "complex"; max_parallel = 3
                require_plan_mode = true; review_docs_first = true
[review]        auto = true            # start reviews when an implementor reports done
[pr]            open = "ask"; mode = "draft"; autofix = false
[orchestrator]  max_usd = 15          # hard batch budget, even with soft tokens.mode
[safety]        redact = true          # from secrets-redactor
[context]       force_at = 0.9         # from context-guard (0 = off)
```

Every new key is settable globally and per project. Guarded keys keep the tighten-only rule for a committed `workflow.toml`, and the local layer and the user can always loosen them.

**Ranking the new keys in `guarded()` (config.ts:286).** Each key gets its own explicit order, because the boolean `tightens` treats `true` as stricter and that is wrong here:

| Key | Strict to loose |
|---|---|
| `pr.autofix` | `false` before `true` |
| `pr.open` | `ask` before `auto` |
| `context.force_at` | low is stricter; `0` (off) is loosest |
| `review.auto` | `true` before `false` |
| `orchestrator.require_plan_mode` | `true` before `false` |
| `orchestrator.review_docs_first` | `true` before `false` |
| `orchestrator.max_usd` | lower before higher |
| `safety.redact` | `true` before `false` |

A test proves a committed `workflow.toml` can't loosen any of them.

---

## Part G. "User can override anything": audit and fixes

The agent can never loosen guarded keys. That is intended: it is the protection against prompt injection. The user can loosen any of them from the global or local layer, the dashboard or `/setup-global`. These are the gaps:

| Blocker | Today | Fix |
|---|---|---|
| Waive or reopen needs a plain external terminal with a TTY | Hard to use from the app | `saw task waive/reopen` run from the app. The guard answers them with a native **`ask`**, so the user approves each one in Claude Code's own permission prompt. `saw sync` never writes an allow rule that matches them |
| Stale task from another session denies edits | Recovery needs CLI commands | `saw task adopt` under the same native `ask`. A button fills it, and the SessionStart message names it |
| A prompt containing "stop … review" waives reviews (false positives, including from notification text) | Regex in `stopReviewsFromPrompt` | **Remove the prompt path completely.** `saw task stop-reviews` goes under the same native `ask` |
| An agent can forge a user prompt (`claude -p`, `claude "<prompt>"`, `start_session`, `SendMessage`), so "only the user types prompts" is false | `stopReviewsFromPrompt` (main.ts:802) trusts prompt text | No owner override reads prompt text. The guard also denies any tool input (Bash, `start_session`, `SendMessage`) that carries a `saw task waive/reopen/adopt/stop-reviews` command, so one session can't approve on behalf of another. There is a test for each path |
| `capQuestion` tells you to run `bun cli/src/main.ts` | Wrong outside this repo | Print `saw task reopen/waive` |
| Deny messages don't say how to override | Varies by guard | Every deny ends with `override: <setting> (global/local) or saw task <cmd> (you approve it)` |
| `task start` silently overwrites an open task | Data loss | Refuse without `--force` |
| Deprecated keys still enforced (`review_session`) | Blocks PRs | Removed, and `saw migrate` rewrites them |

**Protected branches and PRs by default** (owner request, 2026-12-09, after a direct push to `release/v2.0.0` bypassed GitHub's PR rule). `branch.protected` (default `["<default>", "release/*"]`, glob match) makes the guard deny a commit, merge, cherry-pick or rebase on a protected branch and any push that lands on one, including `HEAD:<protected>` and other refspec forms from another branch. The deny says to cut a `<type>/<kebab>` branch and open a PR. `pr.required = true` makes commits on an unprotected branch that no PR covers a capped nudge at Stop and a line in `saw task status` ("open a PR (pr.mode)"). The user loosens either key from the global or local layer, or lets one change through with `saw branch allow <branch>` under the same native `ask`. A committed `workflow.toml` may only add to `branch.protected`; the agent never loosens either. `pr.after_merge = "ask"` (owner request, 2026-12-12) asks before a commit or push on a branch whose PR was merged or closed, and `saw branch fresh <type>/<kebab>` moves the work to a new branch from the updated base; without `gh` it is skipped with a note. The Stop gate stores a fingerprint of each block (task, missing and failed checks, working-tree contents) in `.saw/stop-block.json`: an unchanged repeat lets the agent stop with a one-line status, and a `saw run` in flight lets it stop quietly (owner request, 2026-12-12).

**Narrower guards, same protection** (owner request, 2026-12-09):
- The signing-key guard matches only the saw home (`~/.saw`, `$SAW_HOME`, `$HOME/.saw`, `%USERPROFILE%\.saw`, `$env:USERPROFILE\.saw`, the absolute path in either slash direction), never the project's `.saw/` folder or the key's bare name in a search or message. Path fields naming the key, a wildcard under the saw home, or the saw home itself are denied; a shell command that goes into, lists or reads the saw home gets a native `ask`. The key code lives in `signing-key.ts`.
- `safety.rm_rf = "target" | "ask" | "deny"` (default `target`): a recursive delete (`rm -rf`, `Remove-Item -Recurse`, `rd /s`, `rmdir /s`) is judged by what it deletes. Roots, home, the repo root or above, `.git`, the saw home, a bare `*` or `.*`, an unresolvable variable and anything outside the repo are denied; untracked or gitignored paths, the temp dir and the repo's own worktrees go through; tracked paths ask. A committed `workflow.toml` may only tighten it.

**Why not `!` prefixes** (arch review, 2026-12-09): a prompt starting with `!` runs in Claude Code's bash mode, so the hook may never see it, and a `/` command can be called by the model. A native `ask` is what Claude Code already uses for "the user must approve this". **Stage 1 gate:** a test proves the `ask` reaches the user in every permission mode, auto and bypass included. If any mode lets it through without the user, that mode falls back to the TTY path and says so.

---

## Part J. ADR status and lock (owner request, 2026-12-09)

**Status values:**
- `proposed`
- `accepted`: decided but not built
- `completed`: built and checked against the code; **locked**
- `superseded by NNNN`
- `rejected`

**Locked means:**
- The guard denies `Edit` and `Write` on an ADR whose Status is `completed`, `superseded` or `rejected`. The only exception is an edit confined to the header lines (`Status`, `Amended by`, `Superseded by`).
- A change is a new ADR that says `Amends:` or `Supersedes:`, and the old ADR's header gets the matching link.
- The user can unlock an ADR with `saw adr unlock <n>`, under a native `ask`.

**Keeping statuses true:**
- A stage's PR moves the ADRs it finishes to `completed` (listed in `saw task report`).
- `/docs-setup-or-review` and `saw memory lint` flag ADRs that look out of date: `accepted` ADRs whose code exists, and `completed` ADRs whose code is gone.
- The orchestrator treats only `proposed` and `accepted` ADRs as open work.
- The global CLAUDE.md fragment gets one line: "Never edit a completed ADR; write a new one that amends it."

**Done now (stage 0):**
- 0001, 0002 and 0003 are `completed`, checked against `origin/release/v2.0.0`.
- 0005 is `accepted`. Its one gap, the `saw-org` marketplace entry, is fixed in stage 1.
- 0006 is `proposed` and amends 0002.

The guard and `saw adr unlock` ship in stage 1.

---

## Part K. Cost: cheap by default (owner request, 2026-12-12)

saw exists to make Claude Code cheaper and easier, so no part of saw may multiply turns or re-run work when nothing has changed. These problems turned up during the stage 1 run itself:

| Cost driver seen | Fix | Stage |
|---|---|---|
| Hook rewrites and repeated Stop blocks, each a full extra turn over a ~190k context | The no-repeat rule for every hook (stage 1 list) | 1 |
| Any edit resets **all** signed reviews, so every reviewer reruns on the whole diff | **Incremental reviews.** Each signed verdict records the files and hunks it covered. After an edit, only reviewers whose covered files changed rerun, and only on the changed hunks plus context. A finding-fix commit reruns only the reviewer that raised it, unless other files changed. The final pre-PR pass is one combined check that nothing changed since each verdict (a hash check, no model call) | 4 |
| Every reviewer and subagent runs on the session's model (Opus) | **`[models]` per role:** `reviewer = "sonnet"`, `security_reviewer = "sonnet"`, `arch_reviewer = "opus"`, `implementor = "auto"` (Sonnet for a standard unit, Opus for a complex one), `researcher = "haiku"`. These are written into each agent's `model:` frontmatter by `saw sync`. The user can override any of them | 4 (agents), 5 (implementor) |
| No ceiling on what one session or task spends | **`[cost]`:** `task_max_usd` and `session_max_usd` (default off), plus `warn_at = 0.8`. A warning at `warn_at`. At the cap the Stop gate holds, with a native `ask` to continue (same pattern as `context.force_at`). Spend comes from the hook's transcript usage, as `saw context` does now | 4 (settings), 5 (batch rolls up) |
| Coordinator sessions wake for every side-session note, each turn re-reading the whole context | The orchestrator gets batch notes only on state changes (`done`, `blocked`, `question`), not on progress chatter. The kept mods show progress instead | 5 |
| Full test suite reruns after every fix | `saw run tests --changed` runs only the touched files' tests while iterating. The full suite runs once, after the last review (the existing learning) | 4 |
| Large always-loaded context (MCP tools, skills) | `saw doctor` reports connectors and skills that load in every session but weren't used in the last 14 days, and how to turn them off (it never turns them off itself) | 2 |

**Eval:** stage 8's lifecycle eval records tokens and dollars per stage, with and without saw. Stage 9 scores "Cost" as its own row. Any regression against the stage 9 baseline blocks rc.1.

## Part I. Bootstrap and defaults (decided)

**Bootstrap, `bootstrap.sh` and `bootstrap.ps1`.** Both scripts get the same behaviour, each step idempotent with a backup of anything changed.

| Step | Verdict |
|---|---|
| Copy `global/CLAUDE.md` to `~/.claude/saw-workflow.md` and add the `@saw-workflow.md` import | Keep. Rewrite the fragment for the new lifecycle: short, with the skill and button names and the native-first rule |
| `global/settings.example.json` copied only if `settings.json` is missing | Keep. Review the allow, ask and deny rules against the Part N permission-rule split. When `settings.json` already exists, merge only the saw rules, after asking |
| `claude plugin marketplace add` and install `sams-agentic-workflow` | Keep |
| Install `mattpocock-skills` (pinned) | Keep |
| Install `engineering` | **Remove completely**: from bootstrap, from `marketplace.json`, from `saw deps` and from the docs |
| Install mods | Install `prompt-band`, `dashboard-pane` and `workflow-pane` (all three by default) |
| Trail | Install in **both** scripts: ask once, run `bun add -g @trailhq/trail-code`, and fall back to `npm i -g … --ignore-scripts`. `/setup-project` runs `trail init` |
| Softer defaults | Change `AUTOMATION_PRESET` itself (config.ts:185, 203), so existing users get the new defaults too. The `auto` preset stops forcing every ENFORCED_MODE and `trail.mode` to hard, and `enforcement` no longer overrides them. Bootstrap writes a commented `~/.saw/config.toml` only if the file is missing. `saw migrate` shows existing users what changed |
| `saw doctor` at the end | New: prints one OK or fix list |

**Remap the playbook skills that came from `engineering`** (`task_skills` in `cli/src/defaults.ts`):

| Old skill | New skill |
|---|---|
| debug | mattpocock `diagnosing-bugs` |
| architecture / system-design | mattpocock `codebase-design` and `domain-modeling` |
| testing-strategy | mattpocock `tdd` |
| documentation (skills.ts:16, docs.ts:84, main.ts:1841) | saw `/docs-setup-or-review` (stage 3). Until then the step is skipped with a note |
| tech-debt | saw `/clean-up-project` (stage 7). Until then the step is skipped with a note |
| code-review | saw `/start-review-process` (stage 4). Until then it falls back to the signed reviewers |

Skill slots map only to skills, never to agents. `saw sync` must not deny or point at a skill that isn't installed. Each playbook step skips a missing skill with a one-line note.

**Default profile, "auto, softer gates":**

| Area | Default |
|---|---|
| Lifecycle | `automation = "auto"`, `task.register = "suggest"`, `review.auto = true`, `orchestrator.implementors = "auto"`, `pr.open = "ask"`, `pr.mode = "draft"`, `pr.autofix = false` |
| Hard gates (kept) | `verify.mode = "hard"`, `verify.require_review_evidence = "signed"`, `verify.max_review_rounds = 2`, `safety.*` (force push and secrets), `orchestrator.max_usd` |
| Context saving (enforced, the owner's choice on 2026-12-09) | `context.suggest_compact_at = 0.7` gives a nudge with the Handoff button. At `context.force_at = 0.9` the guard holds new edits and tool work at the next safe point. Reads, `saw task` commands and handoff writes stay allowed. The hold tells the user to run `/compact` (keeping the saw keep-list) or `/clear` after a handoff. A hook can't run either command itself. `saw context continue`, under a native `ask`, lets the user carry on once |
| Soft (nudge only) | `routing.mode`, `tdd.mode`, `trail.mode`, `style.mode`, `tokens.mode` |
| Style | `style.mode = "soft"`: the Stop check never blocks or rewrites a reply and shows the user nothing. An overrun becomes one line of context on the next turn; `hard` only restates the cap every turn. `saw migrate` rewrites `hard` to `soft` |
| Git | `autonomy.actions.commit` and `push = "allow"` on convention-named non-base branches. `branch.enforce_names = true`, `branch.fast_forward = true`, `branch.protected = ["<default>", "release/*"]`, `pr.required = true` (Part G) |
| Features off by default | `advisor`, `obsidian`, `about_me` (offered in `/setup-global`), `org` |

**Every feature's default gets reviewed.** Stage 1 adds a test that loads a fresh bootstrap profile (`$SAW_HOME` pointing at a temp folder) and runs it on an empty repo and on a repo with code. It asserts:
- no hook denies an ordinary first edit or a first task;
- `saw doctor` is clean;
- every default skill name resolves;
- every required check either has a detected command or is listed in `verify.allow_unconfigured` with a hint to run `/setup-tests-and-workflows`.

`/setup-global` shows any defaults the user has changed.

---

## Part H. Delivery: stages, each its own PR off `origin/release/v2.0.0`

**0. Docs first.** Write ADR 0006 (simplified lifecycle) and `docs/plans/v2/15-lifecycle-and-buttons.md` from this plan. Arch-reviewer, then your approval.

**1. Remove and fix** (critical-path guard code, so complex tier):
- The A.7 **removals with no replacement**: `review_session`, `split`, `autopilot`, `[sessions] new_per`. A command that gets a replacement later (`saw next`, `saw plan`, `saw start`, `roadmap`) stays for now, gets a deprecation note, and is removed in the stage that ships its replacement.
- Folding the guards from the mods into the core, then disabling the folded and dropped mods so nothing runs twice. Their plugin settings are carried across to the core keys.
- The Part G fixes (native `ask` overrides, removing the prompt path, denying forged override inputs).
- `saw migrate`:
  - backs up the config before any rewrite;
  - removes `sessions.mode` from ENFORCED_MODES (config.ts:177);
  - rewrites `verify.require_review_evidence = "review_session"` to `"signed"` and drops that rank (config.ts:165);
  - removes the review_session guard action (guard.ts:38).
- `saw-org` added to the marketplace (then ADR 0005 moves to `completed`).
- The Part J ADR lock in the guard, and `saw adr unlock`.
- Part I: bootstrap parity, `engineering` removed, skills remapped, the `AUTOMATION_PRESET` change, and the fresh-bootstrap test **for what exists at this stage**. Each later stage adds its own assertions to that test.
- Doc drift fixed (COMMANDS hooks table, advisor in the tier table, router §3).
- **Stop gate stops repeating itself** (owner request, 2026-12-12). Today, while a task is unverified, the gate blocks every turn-end and re-sends the same missing-checks list, even when the session is only waiting on a background `saw run`. The fix:
  - **Fingerprint:** each block stores a fingerprint of its missing checks and the tree hash in `.saw/`.
  - **Nothing changed since the last block:** let the stop through, with a one-line status as a `systemMessage`.
  - **A `saw run` still in flight:** let the stop through quietly. `saw run` writes a running marker and clears it on exit.
  - **Anything changed** (a new edit, a check result, a review): the gate blocks again as normal.
  - **Hard gates are unchanged.** A PR or push still needs Verified.
  - **Tests:** a repeat stop with no change passes, and a change after a block blocks again.
- **No repeat prompting, in any hook** (owner request, 2026-12-12). The Stop-gate rule above applies to every hook, in the core and in the kept mods.
  - **Shared helper:** `cli/src/hooks/once.ts` exports `once(kind, key, fingerprint)`. Every hook that blocks or adds context goes through it; it absorbs the existing `guardHookOnce`.
  - **State** lives in `.saw/hook-seen.json`, per session. It is cleared after a compact, so the model sees each note once more after losing its context.

  | Hook | Today | Rule |
  |---|---|---|
  | Stop `gate` | Blocks every turn-end with the same list | As above |
  | Stop `style-check` | Blocks and forces a rewrite, which means a second reply | Never blocks. Soft mode only: one note on the next turn |
  | SubagentStop `subagent-hook` (report bounce) | Can bounce the same report again | Bounces once per report fingerprint. An identical resend passes, with a note to the orchestrator |
  | UserPromptSubmit `context` (recommend, compact, register, plugin offers) | The same line can appear on every prompt | Each note at most once per session, or once per task when it is task-specific. It comes back only when the state behind it changes (for example context % crossing the next threshold) |
  | SessionStart `session-start` | Fine, except the stale-task note, which repeats on every resume | The stale-task note appears once per session |
  | PreToolUse `guard` denies | The full deny text on every attempt | Still denies every time, because safety is unchanged. The full text comes first, then a one-line "denied again: `<rule>`" for the same rule in the same session |
  | PostToolUse `session-hook`, `format-hook`, PostToolUseFailure | Notes per call | Each note once per file per task |
  | Mods (`prompt-band`, `dashboard-pane`, `workflow-pane`) | UI only | Unchanged. Any note they add uses `once` |

  - **Input hygiene:** no hook reads text from tool output or session notes as an owner instruction (Part G). The false "stop reviews" waiver from a quoted session note is a test case.
  - **Hard bound:** `verify.stop_block_cap` stays as the hard limit on blocks.
  - **Test:** `cli/test/hook-repeat.test.ts` runs each hook twice with identical input.
    - The second run must not block and must add no repeated context.
    - A changed input must fire again.
    - A guard deny must still deny.
- **Merged-PR guard** (owner request, 2026-12-12). This stops new work landing on a branch whose PR has already been merged or closed.
  - **Setting:** `pr.after_merge = "ask"` (`ask`, `deny` or `off`), settable globally and per project.
  - **What it guards:** `git commit` and `git push`.
    - The guard looks up the current branch's PR state with `gh pr view <branch> --json number,state`.
    - The result is cached in `.saw/` for 5 minutes and refreshed after every push.
    - If the state is `MERGED` or `CLOSED`, it asks (or denies): "PR #N for `<branch>` was merged. Start a new branch from the updated base and open a new PR."
  - **`saw branch fresh <type>/<desc>`:**
    1. Fetches the base.
    2. Creates the new branch from `origin/<base>`.
    3. Carries uncommitted changes across.
    4. Cherry-picks any commits made after the merge, then prints the PR step.
  - **Notes:**
    - SessionStart and UserPromptSubmit add a one-line note once per session when the current branch's PR has merged.
    - For a stacked PR whose base branch merged, the guard suggests a retarget.
  - **Without `gh` or offline:** the guard skips the check and prints a one-line note. It never blocks.
- **Version bumps** (owner request, 2026-12-12):
  - Bump to `2.0.0-beta.5`. The redirect fix (#114) shipped without a bump, so installs stayed on the cached `beta.4` code.
  - Add a CI check that fails a PR into `release/*` or `main` when files under `cli/`, `hooks/`, `skills/`, `agents/`, `mods/` or `packages/` change but `.claude-plugin/plugin.json` keeps the same version.
  - Each mod's own `plugin.json` gets the same check.
  - Docs-only PRs are exempt.

**1b. Modularise (owner request, 2026-12-12).** This stage only moves code: no behaviour changes, no new features, and the full test suite must pass unchanged before and after. It runs straight after stage 1, because stage 1 removes autopilot, review-session and split first, and because stages 2 to 7 all add commands. Measured on `origin/release/v2.0.0`:

| File | Lines | Problem |
|---|---|---|
| `cli/src/main.ts` | 1914 | `run()` is one ~830-line function (L295-1122) with 63 `if (command === …)` branches and 62 imports. Every new command edits it, so it is the merge-conflict hotspot |
| `cli/src/task.ts` | 1039 | 55 functions across six concerns: task state, check results, required checks and steps, status and gate, git tree fingerprints, tier floor and low-risk lane |
| `cli/src/signed-review.ts` | 648 | Reviewer selection, signing and verification, and prompts in one file |
| `cli/src/defaults.ts` | 617 | Mostly data, so it can stay. Split only `task_skills` and the presets if they grow |
| `cli/src/` | 69 files | Flat. Related files share only a name prefix: `dashboard-*` (4), guards (`guard`, `verify-guard`, `routing-guard`, `model-guard`, `org-gate`), and context (`context`, `compact`, `autocompact`) |
| `mods/render/hooks/render.tsx` | 3048 | Nothing to do: the mod is dropped in stage 1 |

What changes:
- **Commands:**
  - `cli/src/commands/<area>.ts` holds one file per command group (config, task, docs, doctor, deps, mods, eval, and so on).
  - Each file exports `{ name, subs?, run(ctx, args) }`.
  - `main.ts` keeps only `parseArgs`, the hook dispatch and a registry table, and should end up under 200 lines.
  - A new command means a new file plus one registry line.
- **`task.ts`** becomes `cli/src/task/`:
  - `store.ts` (state I/O)
  - `checks.ts` (results and required checks)
  - `steps.ts` (steps and skills)
  - `status.ts` (status, gate and report)
  - `tree.ts` (git fingerprints)
  - `floor.ts` (tier floor, diff and low-risk lane)
  - `index.ts` re-exports everything, so callers keep importing from `./task` and diffs stay small. The old `task.ts` is deleted so the path resolves only one way.
- **`signed-review.ts`** becomes `review/select.ts`, `review/sign.ts` and `review/prompts.ts`, with the same re-export rule.
- **Folders** for the prefix families: `guards/`, `dashboard/`, `context/`.
  - Moves use `git mv`, so history follows.
  - Every import path is updated in the same commit.
- **Size guard,** a new test (`cli/test/size.test.ts`):
  - It scans `cli/src`, `cli/test`, `hooks/`, `mods/` and `packages/`, skipping `node_modules` and the dropped mods.
  - It fails when a file passes 500 lines or a function passes 120 lines.
  - Test files may reach 600 lines. Anything above that gets split by area.
  - Files over a limit today, such as `packages/org/src/board.ts` at 495 lines and `mods/dashboard-pane/hooks/register.tsx` at 438, are measured at the start of 1b. Each is split in 1b or allowlisted with a reason and an owner stage.
  - The test calls the generic `saw` size feature below, so saw checks itself with the same code its users get.
- **Size as a workflow feature** (owner request, 2026-12-12), for every project saw runs in:
  - **Settings** (a new `[structure]` group), global and per project:
    - `max_file_lines = 500`
    - `max_function_lines = 120`
    - `max_test_file_lines = 600`
    - `mode = "soft"` (`off`, `soft` or `hard`)
    - `allow = []` (paths, each with a reason)
    - `include` and `exclude` globs. Defaults skip `node_modules`, `vendor`, build output, lock files and generated files.
  - **Nudge while coding:** a PostToolUse hook on Edit and Write. It sends one short note to the model's context, naming the file, its size and a suggested split.
    - It fires only when an edit takes a file from under a limit to over it, never on every edit to a file that is already large.
    - It fires at most once per file per task. Flagged files are stored in the task state in `.saw/`.
    - It never blocks a Stop and never asks for a rewrite, so it cannot cause double replies (the style-check lesson).
  - **Check:** `saw run size` measures only the files in the task diff. In `soft` mode it reports. In `hard` mode it is a required check for standard tier and above.
  - **Upkeep:** `/clean-up-project` (stage 7) lists every file over a limit across the repo.
  - **Languages:** file lines for any text file. Function lines use Trail spans when Trail is available and a brace or indent heuristic otherwise. That covers TS/JS, PHP, Python and Go.
  - Data files such as `defaults.ts` go on an allowlist that names the reason.
  - It counts lines the way `wc -l` does. PowerShell's `Measure-Object -Line` skips blank lines and undercounts.

Why it pays off:
- An edit then needs one small file rather than a range hunt through `main.ts`.
- Reviewers see a focused diff.
- Stages 2, 3 and 7 no longer collide in `run()`.

Tier: standard, with the arch-reviewer run on the folder layout before any move. Verification:
- the full `bun test` passes before and after with the same test count;
- `saw doctor` is clean;
- every hook entry in `hooks/hooks.json` still resolves;
- `trail build` runs after the moves.

**2. Settings and setup:** `saw config conflicts`, `/setup-global`, `/setup-project`, retire `workflow-setup` and `saw-settings` (as aliases).

**3. Register and docs:** `saw task register`, `/register-task`, `/docs-setup-or-review`; remove `saw next`, `saw start` and `roadmap`.

**4. Review and PR:** `saw review start`, `/start-review-process`, `review.auto`, `saw pr open`, `pr.*`, the fix-commit push-gate test, and the Part K review cost items.

**5. Orchestrator** (complex): `saw batch` (with `claim` and the batch budget), `/planner-and-orchestrator`, `/implementor`, the implementer agent rework, the SubagentStop batch filing, the batch integration review, the hook matchers, the workflow-pane batch view; remove `saw plan`.

**6. Buttons.** Each of stages 2, 3, 4, 5 and 7 adds its own button as its skill lands, and a button appears only once its skill exists. Stage 6 itself runs last of those: it does the band layout, the visibility rules, the status line and the kept-mods checks.

**7. Upkeep skills:** `/clean-up-project` (cleanup-auditor), `/setup-tests-and-workflows` (`saw ci`).

**8. Release prep:** rewrite FEATURES and COMMANDS, run `saw eval` (with and without saw, plus a new eval for the full lifecycle on a scratch repo), run stage 9, then tag rc.1.

**9. Rate and grill (after every 2.0.0 ADR and stage has landed, before rc.1 is tagged).** This is a product review, not a code review. It runs in a fresh session on a clean checkout of `origin/release/v2.0.0` and follows the brief below exactly. Its scorecard goes in `docs/reviews/2.0.0-grill.md`. Any score below 3 becomes a registered task before rc.1.

**Order: 1 → 1b → 2 → 3 → 4 → 5 → 7 → 6 → 8 → 9, one at a time.** Before 1b, stages 2, 3 and 7 all edit `run()` in `main.ts`. After 1b each gets its own command file, but they still share `defaults.ts`, the schema and COMMANDS.md, so they stay sequential unless the owner chooses parallel sessions and accepts small conflicts in those three files.

### Stage 9 brief (send as written)

> Rate and grill sams-agentic-workflow 2.0.0 as a new user would meet it. Use trail first for code. Don't change any code: report only.
>
> **1. Use it for real, from zero.** Set `SAW_HOME` to a temporary folder. Run the bootstrap script on Windows (PowerShell 5.1), plus Git Bash if you can. Then, on two scratch repos (one empty, one with a small bun or Laravel app), go through the whole lifecycle using only the buttons and skills:
> 1. `/setup-global`
> 2. `/setup-project`
> 3. `/docs-setup-or-review`
> 4. Register task
> 5. Plan & orchestrate, with 2 units (one subagent, one session)
> 6. Auto-review
> 7. Checks
> 8. Draft PR, with `pr.open = ask`
> 9. `/clean-up-project`
> 10. `/setup-tests-and-workflows`
>
> Time each step. Count:
> - the prompts you had to answer;
> - the denials you hit;
> - the times you had to leave the app, for a terminal or a file edit.
>
> **2. Grill each feature** with the `mattpocock-skills:grilling` approach. For every skill, button, hook, default and setting, ask:
> - Would a user miss it if it were gone?
> - Does Claude Code already do it natively?
> - Is its message clear, and does it say how to override?
> - Does it ever block ordinary work wrongly?
> - Can the user undo or override it from inside the app?
>
> **3. Score each area 1 to 5** with one line of evidence (a command, a file:line or a timing). Never score from the docs alone. The areas:
> - Setup and bootstrap
> - Defaults
> - Lifecycle flow
> - Buttons and panes
> - Reviews and evidence
> - Orchestration
> - PR and auto-fix
> - Override and control
> - Native-first fit
> - Docs and help
> - Speed and token cost (`saw eval`, with and without saw)
> - Reliability (hangs, crashes, stale state)
>
> Add an overall score and a one-line verdict: would you install this on a new project tomorrow, and why or why not?
>
> **4. Compare against the baseline** in the 2026-12-09 grill note in plan 15 (stage 9). Name what got better, what got worse, and what is still missing.
>
> **5. Output:**
> - `docs/reviews/2.0.0-grill.md` with the scorecard and the top 10 fixes, ranked by user pain, each sized S, M or L;
> - one line per proposed `saw task register`.
>
> Label the result Verified, Partial or Not verified, depending on how much of the lifecycle you actually ran.

### Stage 9 baseline (2026-12-09, `origin/release/v2.0.0` at 2b81f31, before this plan)

Scored from the stage 0 inventory and from this session's use. No fresh bootstrap run was done, so this is **Partial**.

| Area | Score | Evidence |
|---|---|---|
| Setup and bootstrap | 2 | The `.sh` and `.ps1` scripts differ. The `engineering` plugin dependency stopped the plugin loading (learning 2026-11-09). No default `~/.saw/config.toml` is written |
| Defaults | 2 | Hard gates are on by default. A stale task from another session denies every edit. `review_session` is still enforced |
| Lifecycle flow | 2 | Each stage exists, but nothing links one to the next. Reviews don't start on their own |
| Buttons and panes | 3 | prompt-band works, but its buttons are generic, and two of the ten mods duplicate the core |
| Reviews and evidence | 4 | Signed verdicts tied to the tree hash are strong. Problems: the diff scope doesn't match the prompt, and the "stop review" phrase matches by accident |
| Orchestration | 1 | `autopilot`, `split`, the implementer agent and the org dispatcher overlap, and there is no batch state |
| PR and auto-fix | 2 | There is no draft or ready setting and no auto-fix setting. `review_session` blocks `gh pr create` |
| Override and control | 2 | Waive and reopen need an external terminal. Deny messages don't say how to override. `task start` overwrites an open task |
| Native-first fit | 2 | saw has its own plan, handoff and worktree flows next to Claude Code's native ones |
| Docs and help | 2 | COMMANDS.md has drifted from the code. Router §3 is stale. `saw-org` is missing from the marketplace |
| Speed and token cost | 3 | Trail and quiet `saw run` save tokens, but there are many hook messages each turn. No eval was run this time |
| Reliability | 3 | There have been past test hangs (now bounded), and the stale-task deadlock |
| **Overall** | **2.3** | Powerful safety core, but too many parts and too much friction. I would not yet put it on a new project without hand-tuning |

## Verification

- **Per stage:** `bun test` on the touched test files (`cli/test/<area>.test.ts`; new `batch.test.ts`, `register.test.ts`, `config-conflicts.test.ts`, `review-start.test.ts`, `pr-open.test.ts`), `saw mods check prompt-band workflow-pane`, `saw doctor`, then the full suite once at the end of each stage. Bound every run (no stdin waits).
- **Migration:** run `saw migrate --dry-run` against your real `~/.saw/config.toml` and this repo's `workflow.toml`. Every removed key must be rewritten, and nothing guarded may be loosened.
- **End-to-end** on a scratch repo:
  1. `/setup-project`, then `/docs-setup-or-review` fills blank docs.
  2. **Register task** button opens a spec.
  3. **Plan & orchestrate**: plan mode, ADR reviewed, 2 units (one subagent, one session).
  4. Each unit's `done` auto-starts reviews scoped to its worktree (check `.saw/signed-reviews.jsonl` per checkout).
  5. Checks run only after the reviews.
  6. Draft PR opened with `pr.open=ask` after a yes.
  7. `pr.autofix=true` enables Auto-fix.
- **Kept mods work correctly** (stage 6 gate, and re-run at release):
  - **prompt-band.** Each button is tested with `ui.press` (`mods/prompt-band/tests/band.test.tsx`) to fill the right command. Then:
    - visibility rules hold: no diff means no Start review; not Verified means no Open PR;
    - Improve and Handoff respect the cooldown and the daily cap;
    - the status line shows task, batch, ctx % and $ correctly with no task, an open task and an over-budget task;
    - a manual check in the app.
  - **dashboard-pane:**
    - opens and closes; Refresh works;
    - on/off and enum pickers write to the right layer;
    - the conflicts view matches `saw config conflicts`;
    - a project Open and Set up works;
    - no orphaned `saw dashboard --serve` process after Close.
  - **workflow-pane:**
    - refreshes after each turn and each `saw` command;
    - shows the checks and the batch table correctly for 0, 1 and 2 units.
  - **Folded mods, parity tests:** each behaviour of guardrail-hook, pre-pr-gate, context-guard and secrets-redactor gets a guard or hook test proving it still fires from the core (branch name, attribution, pre-PR skills, the force-at hold (its `!override` prompt is replaced by `saw context continue` under a native `ask`), redaction and restore, hardcoded-secret block).
  - **Every kept mod:** `saw mods check <name>` passes; `saw doctor` reports all three installed and enabled after a fresh bootstrap.
- **Override audit:** for each blocker in Part G, trigger it, then clear it with the printed override from inside the app (no external terminal).
