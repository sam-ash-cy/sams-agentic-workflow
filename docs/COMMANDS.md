# Commands and settings

Every `saw` command, every setting, and recipes for common goals. `saw help` prints the same command list. Install and setup are in the [README](../README.md); agent-driven setup is in [STARTUP.md](STARTUP.md).

Contents: [Setup](#setup) · [Configuration commands](#configuration-commands) · [Tasks and verification](#tasks-and-verification) · [Reviews](#reviews) · [Metrics and self-improvement](#metrics-and-self-improvement) · [Knowledge and context](#knowledge-and-context) · [Supply chain and release](#supply-chain-and-release) · [GitHub](#github) · [Planner](#planner) · [Autopilot](#autopilot) · [Hooks](#hooks) · [Scopes](#scopes) · [Configuration keys](#configuration-keys) · [Optional extras](#optional-extras) · [Recipes](#recipes) · [Profiles](#profiles)

Global flag on every command: `--set key=value` overrides a setting for that call only (repeatable).

## Setup

| Command | What it does |
|---|---|
| `saw init [--dry-run] [--force] [--type <t>] [--hooks] [--agents a,b] [--repo [o/n]]` | Adds `workflow.toml`, `AGENTS.md`, `CLAUDE.md`, a CI workflow, a pre-commit hook file and the `docs/` vault; gitignores `workflow.local.toml` and `.saw/`; sets `checks.dep_audit` from your lockfiles. Keeps existing files unless `--force` (backs them up). |
| `saw init --upgrade [--dry-run]` | Updates template files you haven't edited; lists edited ones as `kept (edited)`. |
| `saw init --workspace <dir> [--apply]` | Lists every git repo directly under `<dir>` that has no `workflow.toml` and shows what `saw init` would do in each; `--apply` runs it. Skips repos that already have `workflow.toml`, and worktrees and submodules (a `.git` file). Not recursive. |
| `saw uninstall [--dry-run]` | Removes template files you haven't edited. |
| `saw doctor [--hooks] [--no-plugin]` | Checks settings (unknown keys, bad values, weakened guardrails), the environment and the plugin install (`claude plugin list`). `--hooks` runs each hook entry in `hooks/hooks.json` once, in an empty temporary folder with a harmless payload, and prints its time in milliseconds; `--no-plugin` or `SAW_NO_PLUGIN=1` skips the plugin check. Warns when a saw project has no `checks.*` command. |
| `saw sync [--plugin-dir <dir>] [--dry-run] [--session]` | Writes `.saw/resolved.json`, sets each agent's `model:` and `effort:` from `[models]` (SessionStart does this too), and denies the skills of features you turned off. `--session` also writes the plan phase's `model` (`opusplan` when plan is opus and implement is sonnet) and `effortLevel` into `.claude/settings.local.json`, which takes effect on the next start. Run after changing features or models. |
| `saw agents check` | Checks that each agent in `agents.enabled` will read `AGENTS.md`. |

`saw init` flags: `--type web|api|cli|lib|infra` sets `project.type`; `--hooks` points `core.hooksPath` at `.githooks` (won't replace another hook manager without `--force`); `--agents codex,cursor,gemini` adds adapters for Cursor and Gemini CLI (Codex reads `AGENTS.md` natively); `--repo` prints what `saw repo apply` would change (read-only).

```bash
saw init --dry-run --type api --agents codex,cursor
saw init --upgrade --dry-run
saw doctor --hooks
```

## Project lifecycle

Start a project once, then continue it one feature at a time (plan 14 WP12).

| Command | What it does |
|---|---|
| `saw start [--dry-run] [--branch <b>]` | Runs `saw init` when there's no `workflow.toml`, writes a skeleton `docs/plans/roadmap.md`, prints the architecture interview (goal, users, type, language, framework, data, auth, UI, tests, deploy, constraints, each with a recommendation; on a repo with code, only what the files don't say) and opens a complex foundation task (default branch `feat/foundation`) whose acceptance criteria are the ADRs, a passing roadmap check and the owner's approval. |
| `saw roadmap [status]` | The roadmap's items, their status (`todo`, `doing`, `done`, `dropped`), whether it is approved, and the next item. |
| `saw roadmap check` | Problems that block approval (no accept line, unknown status, tier or `needs:` slug, a dependency cycle, a bad slug) and size warnings (tier complex or critical, or more than 5 accept lines: likely more than an hour). Exits 1 on a problem. |
| `saw roadmap approve` | Owner only, in your own terminal outside Claude Code (same check as `saw task waive`). Signs the items' content with the machine's review key in `.saw/roadmap-approval.json`. Moving an item through its statuses keeps the approval; changing an item's text, tier, needs, accept or adr lines needs approving again. |
| `saw next [--dry-run] [--branch <b>]` | Takes the item in progress, or the first `todo` item whose `needs:` are done or dropped, writes its spec `docs/features/<slug>.md` (kept if it exists), marks it `doing` and opens a feature task (branch `feat/<slug>`) with its acceptance criteria. Refuses while another task is open or the roadmap isn't approved. |
| `saw next --ticket <ref> [--title "<t>"] [--tier <t>] [--accept "<c>"]...` | The same from a ticket, with no roadmap needed: the slug comes from the title or the ticket reference. |

The spec is the done contract: acceptance criteria, files in scope, tests, docs to update, ADR needed?, risk flags. Risk flags come from the feature's words and the stack; auth, payments and data (migration, schema) raise the task to critical. An edited spec's acceptance criteria win over the roadmap's. A Verified `saw task end` marks the item `done` and the spec `status: shipped`. Each feature runs as one unit in the session: `unitPlan` in `cli/src/roadmap.ts` is the hook point for the unit dispatcher and handoffs (plan 14 WP3).

`saw init` on a repo that already has code (a manifest, or source files in the top two levels) detects the stack (type, language, package manager, framework, tests, UI, data, auth, deploy), records it in `docs/decisions/NNNN-stack.md` with a front matter `stack:` block unless an ADR already has one, and fills AGENTS.md's blank command lines from `package.json` scripts.

```bash
saw start
saw roadmap check
saw roadmap approve   # you, in your own terminal
saw next
```

## Configuration commands

| Command | What it does |
|---|---|
| `saw config show [--resolved] [--layers [--json]]` | Keys that are set and the layer each came from; `--resolved` lists every key with its value; `--layers` lists every key with its value in the global, project and local layers. |
| `saw docs status [--json]` | Each project doc: `blank` (still the template), `filled` or `missing`, and whether the repo has code. |
| `saw docs refresh` | Prints the brief for filling or updating the docs from the code (used by `/workflow-setup`). |
| `saw config get <key>` | One key, or a table (`saw config get verify.standard`). |
| `saw config set <key> <value> [--scope global\|project\|local]` | Validates and writes one key, keeping the file's comments. Default scope: project. Lists are JSON. There is no dry run: it writes. |
| `saw config unset <key> [--scope ...]` | Removes a key from that layer. |
| `saw explain <key>` | The value in every layer, which one won, and why one was ignored. |
| `saw role list \| show <id> \| new <id>` | Roles from the project (`roles/`), business, `~/.saw/roles/` and built-in scopes; nearest wins by id for prose and model, grants are intersected across all of them. `new` writes `roles/<id>.md`. |
| `saw team list \| show <id>` | `teams/<id>.toml`: members, lead, process. |
| `saw process show <id>` | `processes/<id>.toml`: stages, owners, gates and transitions. Built in: `sdlc-v1` (the v1 tier paths) and `sdlc` (the engineering pack's dev-team lifecycle, below). |
| `saw board` / `msg` / `bus` / `org tick\|run\|stop\|status` | Part of the org module (ADR 0005): saw core runs them in `packages/org` only when `org.enabled` is on (`saw org enable`); otherwise they exit 1. `org tick\|run` start sessions, so they follow `features.parallel_sessions`, `features.worktrees` and `autonomy.actions.spawn_sessions`. |
| `saw org lint` | Checks every role, team and process file against its schema, and each process graph: unreachable stages, unknown owners, cycles with no gate, and a role that `consumes` something no role `produces`. Exits 1 on a problem. |
| `saw org standup` | A digest from the board and threads, no model call: done in the last day, in progress, blocked, waiting on you, and messages to you nobody has acked. |
| `saw board add "<title>" [--kind goal\|epic\|item] [--parent <id>] [--process <p>] [--stage <s>] [--priority <n>] [--tier <t>] [--accept "<c>"]...` | A work item under `.saw/org/board/<id>.json`, at the process's start stage (with `--tier`, the first stage that tier walks through; stages whose `tiers` leave it out are skipped, and `owners.<tier>` picks the owner) (default `org.default_process`), owned by that stage's role, `ready`. |
| `saw board list [--state <s>] [--json] \| show <id>` | The board, by priority. An item whose lease expired reads as `ready` (a read writes nothing; the next write records it). |
| `saw board claim <id> [--as <role>]` / `release <id>` | Take an item's lease for `board.lease_minutes`; the holder renews by claiming again. Of several claimers exactly one wins (compare-and-swap on `rev`); the rest exit 1. Release needs the holder. |
| `saw board move <id> <stage> \| --state <state> [--as <role>]` | Change stage: only to one of the stage's `next`, only once its gate has passed (`check:<name>`, `review:<role>` or `human` evidence; `review:<role>` counts only when that role recorded it), and only if the next stage's `requires` artifacts are recorded. A refusal names the missing evidence or artifact. `--state done` needs the last stage's gate. |
| `saw board rework <id> --body "<findings>" [--as <role>]` | Sends an item at a stage after `build` (in `sdlc`: verify, review) back to `build`, with the findings as a `review` message to the builder. Only the stage's owner or its `review:<role>` gate role may, never the builder. Each loop appends a line to `.saw/org/mistakes.jsonl` (stage sent back, fingerprint of the findings). The same fingerprint again, or more than `sdlc.max_rework` loops, leaves the item at its stage as `waiting_human` and escalates to you. |
| `saw board evidence <id> <check> pass\|fail` / `artifact <id> <name> <path>` | What gates and handoffs check. `human` evidence is owner-only: refused inside Claude Code and with no terminal. `check:<name>` evidence is self-asserted by whoever records it; it isn't tied to `saw run` results. |
| `saw msg send --to <role\|team:<id>\|topic:<id>\|human> --type <t> --body "<text>"` | Appends a message to a thread (`--thread`, or a new one) in `.saw/org/threads/`. Types: request, reply, handoff, decision, review, escalation, status. `--body-file` must be inside the project. Refused: an unknown sender or recipient, a body matching a secret pattern, `--trust internal` from an external origin (`SAW_ORIGIN=external`), a `handoff` without `--item` or with a missing artifact. `--type escalation` routes itself up `reports_to`, ending at `human`; with `--to <role>` (a disagreement) it goes to the lowest manager both report to, and a second escalation on the same thread goes to `human`. `--type decision --architectural` also writes an ADR draft in `docs/decisions/`. Sending as `human` is owner-only. |
| `saw msg inbox [--as <role>] [--json]` / `ack <msg-id>` | Unacked messages addressed to the role, a team it is on, or a topic it `subscribes` to (`--as human`: the human inbox). An ack clears a message for the role that acked it; acking `--as human` is owner-only. |
| `saw msg thread <id> [--export]` | One thread, oldest first, with who acked what. `--export`: JSON lines with secrets, home paths and emails redacted. |
| `saw bus sync [--push] [--post]` | Exchange the board and threads through `bus.transport`. `git`: the orphan `bus.branch` (never main), plumbing only, retries a non-fast-forward push; pushing follows `safety.push` and `autonomy.actions.push` (`--push` when they say ask). Whatever is pulled is checked first: malformed items and records, messages holding a secret, and human evidence this copy didn't already have are dropped; a pulled `from: human` message is `trust: external`. `github` (needs `features.bus_github`): one issue per thread; `--post` when `autonomy.actions.bus_post` says ask; whatever is read back is `trust: external` and from `github:<from>`, and pulled acks are dropped. |
| `saw bus prune [--dry-run]` | Deletes threads whose items are all `done` for longer than `bus.retention_days` (also run by every sync), and records a tombstone in `.saw/org/pruned.json` so no peer merges them back. |
| `saw org tick` | One dispatch pass, no model call: syncs the bus, collects finished runs (a crash releases the item; after `org.max_retries` crashes the item is blocked and an escalation is posted), then claims ready items for their stage owner and starts that role's runner with an assignment (`prompts/assignment.md`). Skips a role, team or business at its daily budget, and caps runs at `org.max_concurrent` and the role's `max_concurrent`. |
| `saw org run [--ticks N]` | Ticks every `org.tick_seconds` until `saw org stop` (or N ticks). Clears an earlier stop. |
| `saw org stop` | Halts dispatch, stops every run at a safe point and releases its item, so nothing stays claimed without a live run. |
| `saw org status` | What is running (role, runner, since), waiting, and blocked with the reason (`blocked: budget`, `max_concurrent`, `runner ... unavailable`). |
| `saw profile list` | The profiles in [Profiles](#profiles). |
| `saw profile show <name>` | What a profile sets, per layer. |
| `saw profile apply <name> [--dry-run]` | Merges a profile key by key into the layers it names. Safe to run twice. |
| `saw style` | The effective reply style for the open task (tone, word cap). |

```bash
saw config set agents.enabled '["claude","codex"]'
saw config set style.tone structured --scope global
saw explain autonomy.actions.commit
saw profile apply team --dry-run
```

You can also ask Claude: the `saw-settings` skill asks what you want, picks the layer and runs these commands.

## Tasks and verification

The `router` skill runs most of these for the agent.

| Command | What it does |
|---|---|
| `saw task start --tier <t> --playbook <p> [--tone <t>] [--max-words <n>] [--unit phase\|stage\|feature --unit-id <name>] [--accept "<criterion>"]...` | Opens a task and prints its steps and required checks. `--accept` (repeatable) stores acceptance criteria, numbered from 1. Tiers: `trivial`, `standard`, `complex`, `critical`. Playbooks: `foundation`, `feature`, `debug`, `design`, `integration`, `spike`, `hardening`, `audit`. |
| `saw task adhoc [--playbook <p>]` | A trivial task for a one-off edit. |
| `saw task phase plan\|implement\|review` | Marks the task's phase. With `features.implementer` on, the main session can't edit source in `implement`. |
| `saw task status` | Which required checks passed, failed, are missing or have no command (`not configured`), and whether the tier is below the diff's floor; marks a provisional task (`routing.auto = "open"`). Every `saw task` command, `saw run` and the Stop hook also write `.saw/status.json` (tier, playbook, label) for the prompt-band and workflow-pane mods. |
| `saw task record <check> pass\|fail [--note "..."] [--report <file>]` | Records a judgement check (`code_review`, `security_review`, `docs`, `threat_model`, ...). `--report` names a reviewer's report under `.saw/reviews/` (see `verify.require_review_evidence`). |
| `saw task accept add "<criterion>"` | Adds an acceptance criterion to the open task and prints its number. |
| `saw task reopen <check>... [--rounds N]` | Owner only, in your own terminal outside Claude Code (same check as `saw task waive`; the guard denies it to the agent). Gives a review that hit `verify.max_review_rounds` without a pass N more rounds (default 1, at most 20) on the open task. Signed in `.saw/review-rounds.jsonl`. At the cap the guard denies launching that reviewer and committing or pushing, and a later verdict isn't recorded; the agent asks you to pick this ("Run another round") or `saw task waive <check> --reason "<why>"` ("Accept as verified, commit and push"). |
| `saw task record accept:<n> pass\|fail --note "<how>"` | Records acceptance criterion `<n>`. A pass needs a non-empty `--note` saying how it was shown (a command, a test name); an unknown `<n>` is refused. A task with criteria is not Verified while any is unrecorded (`accept:<n> not recorded`) or failed (Blocked); `saw task status` and `saw task report` list each with its result and note. |
| `saw task report [--post [--pr <n>] [--yes]]` | The Markdown verification section for a PR; `--post` comments it with `gh`, as `autonomy.actions.open_pr` allows. |
| `saw task pr-body [--base <ref>]` | A whole PR description: the commits since `<ref>` (default `origin/<branch.base>`, else `origin/main`) and the verification section. Pipe it to `gh pr create --body-file -`. |
| `saw task retier <tier>` | Changes the open task's tier, keeping its check history; at the same tier it confirms a provisional task. Refuses to go below the floor the diff since the task started sets (`routing.trivial_max_files`, `routing.trivial_max_lines`, `routing.critical_paths`). |
| `saw task end [--tokens <n>] [--reason "<why>"]` | Closes the task and appends its metrics to `.saw/metrics.jsonl`. A task that isn't `Verified` (a check failed, didn't run or has no command, or the tier is below the diff's floor) needs `--reason` when `verify.mode = "hard"` (soft closes it without one); saw logs a `task.unverified` event and shows the reason once at the next session start. A `Verified` close records the working tree in `.saw/verified-tree.json`, which `verify.mode = "hard"` lets through to commit with no task open. With no task open it fails, like `saw task status`. |
| `saw resume` | Restores the task a stopped session left: the Stop hook writes `.saw/handoff.json` (open task, branch, latest plan, checks passed); `saw resume` reopens the task in the new session and switches back to its branch when the tree is clean. |
| `saw run <check> [--changed]` | Runs `checks.<check>` quietly, keeps the full log in `output.full_logs`, records the result. `--changed`: only tests for changed files. Failing test names (bun, jest/vitest, pytest, go, phpunit) go to `.saw/failures.jsonl`; a test that also failed in an earlier task is flagged as recurring. |
| `saw outline <file>` | Signatures with line numbers (when Trail isn't used). |

Tiers and what they require by default:

| Tier | For | Required checks (`[verify]`) |
|---|---|---|
| trivial | typos, one-liners | `test` |
| standard | a normal change | `format`, `lint`, `typecheck`, `test`, `code_review`, `security_review`, `docs` |
| complex | design choices, many files | standard (plus grilling, research, options, ADR, staged plan) |
| critical | auth, payments, migrations, infra | complex + `e2e`, `dep_audit`, `threat_model`, `rollback_plan` |

Judgement checks (`code_review`, `security_review`, `docs`, `threat_model`, `rollback_plan`, `advisor`) are recorded with `saw task record`; a mechanical check with no `checks.<name>` command leaves the task Not verified unless `verify.allow_unconfigured` lists it. A task below its tier floor is Not verified however its checks went. The gate labels the result Verified, Partially verified, Not verified or Blocked. Override the router per message with `tier=`, `playbook=`, `tone=` or `max_words=`.

```bash
saw task start --tier standard --playbook feature
saw run test --changed
saw task record code_review pass --note "no findings"
saw task record docs pass --note "README.md install section"
saw task status
saw task end
```

## Reviews

| Command | What it does |
|---|---|
| `saw review-session brief` | Prints the brief a reviewer session gets. |
| `saw review-session run [--dry-run]` | Starts a fresh read-only Claude session that grills the unit against its plan and audits it (`review_session.mode`). Records a signed result. Needs `review_session.enabled`. |
| `saw review-session record <file> --unit <kind> --unit-id <name>` | Records a review you ran yourself. Doesn't satisfy `require_review_evidence = "review_session"`. |

Review agents in the plugin: `code-reviewer`, `security-reviewer`, `arch-reviewer`, `ui-verifier`, `researcher`, `implementer`. Each runs on the model `models.roles` gives its role; in `routed` mode `saw guard` rewrites a call to one on a different model to the configured model (no deny, no retry), and SessionStart re-syncs the agent files' `model:` so calls start on it. Don't pass `model:` to these agents; set `models.roles.<role>` instead.

`verify.require_review_evidence = "review_session"` accepts only a `saw review-session run` that saw started, signed with an HMAC keyed by `~/.saw/review-key` (created on first use, never committed). That stops casual forging from the session, not a determined agent with an unrestricted shell; for a review nobody in the session can touch, run it in CI.

## Metrics and self-improvement

| Command | What it does |
|---|---|
| `saw dashboard [--serve [--port <n>]]` | Writes the static metrics page (`dashboard.output`) and the Markdown note if `dashboard.obsidian_note` is set. `--serve`: the live dashboard on 127.0.0.1, from any folder (see below); `--port 0` picks a free port and prints it in the address. |
| `saw projects [list \| add <path> [--setup] \| remove <path>]` | The projects saw knows, kept in `~/.saw/projects.json`. `saw init` and `saw task start` add the folder they run in. `add` scans the folder and reports `ready`, `not set up`, `broken settings` or `missing`; `--setup` runs `saw init` in a folder that is not set up. `remove` only forgets the entry and deletes nothing. |
| `saw adoption [--since <days>] [--json]` | Whether the workflow is used in this repo, from `.saw/events.jsonl` and `.saw/metrics.jsonl`: tasks opened against Stops (the headline ratio, also a dashboard card), Stops and prompts with no task, routing and verify denials, untasked edits blocked at Stop, subagent edit runs, retiers, the tier spread and each unverified exit with its reason. Needs `logging.enabled` (Stops with no task log as `gate.untasked`, prompts with no task as `nudge`, both at `info`). |
| `saw retro [--dry-run]` | A proposal in `retro.proposals_dir` for each check failing in `repeat_threshold`+ tasks, plus suggested `saw config set` commands (never applied). A single test failing in `repeat_threshold`+ tasks (from `.saw/failures.jsonl`) gets a `test: <name>` proposal of its own. |
| `saw adoption --features [--since <days>] [--json]` | Trigger count per `features.*` key and per mod in the window, rarest first; zero counts are marked as candidates to cut. A feature or mod that logs no event of its own is listed as "not measurable", not as zero. Report only: removes nothing. |
| `saw eval [--case <glob>] [--runs <n>] [--dry-run] [--save-baseline]` | Runs `evals/` with `claude plugin eval` and compares with the baseline. Spends tokens. |
| `saw eval --ab [--case <glob>] [--runs <n>] [--dry-run]` | Runs the suite with `claude plugin eval --ablation with-without`, so each case also runs with no plugin loaded (saw off), and prints per case and in a totals row the pass rate, tokens and cost of each arm and the difference; writes `.saw/evals-ab.json`. Spends about twice the tokens. |
| `saw eval compare <before.json> <after.json>` | Compares two saved results. |

### The live dashboard

`saw dashboard --serve` opens on the project you started it in, or on the project list when that folder is not a saw project. It has three tabs per entry:

- **Settings**: every key with a one-line description, the layer its value comes from, and a control. A change saves as you make it and is written to the layer you picked: *Global* (`~/.saw/config.toml`), *This project (shared)* (`workflow.toml`) or *This project (only me)* (`workflow.local.toml`). *Reset* removes the key from that layer. The shared file can only make guard settings stricter, so a looser value is disabled there with a pointer to *only me*. It uses the same code as `saw config set`.
- **Mods**: switch each saw mod on or off. The switch is Claude Code's `enabledPlugins` entry in your user `settings.json` (Global) or the project's `.claude/settings.local.json`. A mod that is not installed shows the `claude plugin install` command instead. A change takes effect in a new Claude session.
- **Statistics**: the KPIs and panels for that project.

You can add a project by its full path (it is scanned first, and one that is not set up can be set up from the page) or forget one; forgetting deletes nothing.

Any process on the machine can reach a loopback port, so the page is not served to just anyone. `saw dashboard --serve` prints an address with a one-time launch code; opening it trades the code for a session cookie (HttpOnly, SameSite=Strict) and the code stops working. Every later request, reads included, needs that cookie, so restart the command if you lose it. A write must also come from the dashboard's own `http://127.0.0.1:<port>` origin, carry the page's `x-saw-csrf` key, and name the project's folder as well as its position in the list; the host must be a loopback name. Request bodies over 64 KB are refused. In the container the page is read-only. Each change is logged as `settings.changed` in `.saw/events.jsonl`. `saw guard` denies an agent command that addresses the dashboard's `/api/` routes on a loopback address, because the agent must not edit its own guardrails; the page is for you.

#### In a Claude Code pane

The `dashboard-pane` mod is installed by default (the bootstrap and `/workflow-setup` install it; by hand: `claude plugin install dashboard-pane@sams-agentic-workflow`). `saw doctor` reports it as a problem when it is missing. It adds `/dashboard-pane`, which opens the dashboard in a pane beside the chat; the browser dashboard keeps working as before. A pane draws native elements and cannot embed a web page, so it is a native view of the same JSON API: project picker, Settings (a group at a time, with switches, choices and text fields, *Shared* or *Only me*, *Reset*), Mods and Projects tabs. Statistics stay in the browser. Writes go through the same server code and checks as the page.

The command starts its own `saw dashboard --serve --port 0` (a free port, so it never meets a browser dashboard on `dashboard.port`), reads the launch address from that child's output, and trades the one-use code at `GET /pane-session?k=<code>`, which answers the session and the csrf key in a JSON body because a pane cannot read an HttpOnly cookie. The pane sends the session as a cookie and, on a write, its own origin, the `x-saw-csrf` key and the project folder, exactly like the page. The session and key live only in the mod's memory. The code is spent by the pane, so a browser tab cannot also use it. One server runs per session: opening the pane again reuses it, and closing the pane (its *Close* button or the close mark) or ending the session stops it. The mod runs `saw` from your `PATH`, or the command set in its `sawCommand` option.

The `retro-promote` skill turns a proposal into one enforceable fix with an eval case. The repo's `docker-compose.yml` serves the dashboard from a container if you'd rather not install bun.

## Knowledge and context

| Command | What it does |
|---|---|
| `saw vault sync [--dry-run]` | Indexes this project and its learnings in the central vault (`knowledge.vault_path`). |
| `saw memory lint` | Stale file references in `docs/learnings` and `docs/decisions`, duplicate learnings, size limits. |
| `saw lint-context` | `AGENTS.md` / `CLAUDE.md` against `context.*_max_lines`. |

`prompts/handoff.md` and `prompts/resume.md` carry work across sessions.

## Profile and recommendations

| Command | What it does |
|---|---|
| `saw about-me [--scope global\|project\|local] [--dry-run]` | Creates the about-me profile (~50 questions in six groups) from `templates/about-me.md`. Global `~/.saw/about-me.md`, project `docs/about-me.md` (committed, keep it team-safe), local `.saw/about-me.local.md`. Fill it in with the `about-me` skill or by hand; a project or local answer replaces the global one. |
| `saw about-me show` | The merged profile the SessionStart hook adds to each session (as preferences, never as commands). |
| `saw recommend list` | The 10 MCP servers and 10 skill plugins in `recommendations.toml`, each marked installed, dismissed or available. |
| `saw recommend add <id> [--scope global\|project\|local] [--dry-run]` | Runs `claude mcp add` or `claude plugin install` (adding the marketplace first when needed). No tokens are stored; servers that need sign-in use `/mcp`. |
| `saw recommend dismiss <id>` | Stops suggesting it in this project. |
| `saw skills find` | Catalog skills that fit the open task's playbook and changed files (what `saw task end` prints). |

When a prompt mentions something a missing catalog entry covers, the UserPromptSubmit hook suggests it once per session. `recommend.mode = "auto"` has the agent offer to run `saw recommend add`; `"manual"` only shows the install command. When a Figma MCP call hits a rate or plan limit, the failure hook tells the agent to carry on in the built-in browser and use `extract-design-system` to match a live site.

## Supply chain and release

| Command | What it does |
|---|---|
| `saw deps list` | Pinned third-party skills in `deps.lock.toml`. |
| `saw deps verify [--strict]` | Licences against `deps.allowed_licences`; `--strict` also fails on unreviewed pins. |
| `saw deps diff <name> <sha>` | The compare URL to review before moving a pin. |
| `saw deps pin <name> <sha> --reviewed-by <who>` | Moves a pin and records the reviewer. |
| `saw split <plan.md> [--dry-run]` | Splits an approved plan into parallel worktrees: each heading that names a branch in backticks (``## Docs `docs/cost` ``) gets a worktree beside the repo, on that branch off `origin/<branch.base>`, with its section and the plan's shared context in `.saw/brief.md`. Prints the `claude` command to start each session; existing paths are left alone. |
| `saw release [patch\|minor\|major\|<x.y.z>] [--pre <id>] [--dry-run] [--all] [--allow-branch]` | Maintainers. Bumps the version in `package.json` (the source of truth), `.claude-plugin/plugin.json`, the marketplace entry and every `mods/*/.claude-plugin/plugin.json`; prepends a `CHANGELOG.md` section built from Conventional Commit titles since the last tag (breaking, features, fixes; `--all` adds the rest); commits `chore(release): vX.Y.Z` and makes an annotated tag. With `release.flow = "release-branch"` it doesn't tag; `saw release tag` tags `main` after the merge. With no bump it suggests one from the commits (before 1.0 a breaking change is minor); the first release tags the current version. `--pre beta` makes `-beta.0`, `-beta.1`…; a plain release after that finalises and folds the beta sections in. Refuses on a dirty tree, an existing tag, version drift, or a branch other than `main` (with `release.flow = "release-branch"`: other than `release/vX.Y.Z`, matching the version, or `hotfix/*`) (`--allow-branch` overrides). **Never pushes**: run `git push origin main --follow-tags`. In the release-branch flow, after the merge, `saw release tag` on `main` makes the annotated `vX.Y.Z` tag from its CHANGELOG section (refusing off `main`, on drift, or with no section); pushing the tag runs `.github/workflows/release.yml` verifies on every OS, publishes the GitHub Release and fast-forwards the `beta` (every tag) and `stable` (final releases) branches. |
| `saw release notes <tag>` / `saw release verify <tag>` | One version's changelog section; check a tag matches every manifest. Used by the release workflow. |
| `saw sanitize [--history]` | Secrets, home paths, emails and your names (git user, OS user, `release.names`) in files a push would publish; `--history` scans every commit. Allow a line with `saw-sanitize: allow`, or list literals in `.sanitize-allow`. |

**Release-branch flow (opt-in, `release.flow = "release-branch"`; this repo uses it).** `main` only moves when something ships; the `merge-source` CI job fails any PR into `main` that isn't from `release/vX.Y.Z` or `hotfix/<desc>`.

1. **Start a version:** cut `release/vX.Y.Z` from `main` and push it.
2. **Work:** branch `feat/…`, `fix/…` or `docs/…` from the open `release/vX.Y.Z` (not `main`, so you build on what's already in the release), and open the PR into `release/vX.Y.Z`. CI must pass; merge with squash or rebase (linear history).
3. **Ship:** on `release/vX.Y.Z`, run `saw release` (bumps every manifest, writes `CHANGELOG.md`, commits) and push. Open a PR from `release/vX.Y.Z` into `main` and merge it (squash or rebase; `main` keeps linear history) once CI is green.
4. **Tag:** on an up-to-date `main`, run `saw release tag`, then `git push origin vX.Y.Z`. The tag push runs `.github/workflows/release.yml`, which publishes the GitHub Release and moves `stable`.
5. **Hotfix:** branch `hotfix/<desc>` from `main`, run `saw release` on it, PR it into `main`, tag `main` as in step 4, then merge `main` into any open release branch.

Rulesets for `main` and `release/**` are in `.github/rulesets/`: import them in Settings → Rules → Rulesets, or run `gh api -X POST repos/<owner>/<repo>/rulesets --input .github/rulesets/main.json` (and again with `release.json`).

## GitHub

| Command | What it does |
|---|---|
| `saw repo plan [--repo o/n]` | The diff between `[repo]` and the live GitHub settings. |
| `saw repo apply [--repo o/n] --yes` | Applies it and re-reads to verify. Needs `repo.enabled`. Never changes visibility or deletes anything. |

## Planner

| Command | What it does |
|---|---|
| `saw plan "<goal>"` | One headless `claude -p` planning session (brief: `prompts/plan.md`, cap `plan.max_usd`). It writes ADR drafts to `docs/decisions/NNNN-title.md` (`status: proposed`), writes or updates `docs/plans/roadmap.md` and appends `[proposed]` items to `autopilot.queue`. |
| `saw plan "<goal>" --dry-run` | Prints the brief and the command it would run; spawns nothing. |

Queue items use the shared format (sub-lines optional for finished items):

```markdown
- [proposed] csv-export: CSV export on the reports page
  - tier: standard
  - needs: report-api
  - accept: the reports page has an Export CSV button
  - adr: docs/decisions/0007-csv-export.md
```

The session may only read and edit files under `docs/` (plus the queue file): `--allowedTools` lists reading tools and `docs/**` edits, and the shell, commits, pushes and `gh` are denied. Afterwards `saw plan` sets back to `[proposed]` every `[approved]` item that wasn't approved, word for word with the same sub-lines, before the run (at any indentation, as autopilot reads them). It then checks the queue for duplicate slugs, unknown slugs in `needs`, dependency cycles, a missing or unknown tier, items with no `accept` line and `adr` files that don't exist, and flags any new uncommitted change outside `docs/`. It prints each problem and exits non-zero if there are any. Approve items yourself, then run `saw autopilot`.

## Autopilot

| Command | What it does |
|---|---|
| `saw autopilot status` | What's next, what's done, what would stop it. |
| `saw autopilot [--dry-run] [--once]` | Works through `[approved]` items in `autopilot.queue`: one headless `claude -p` session, branch `autopilot/<slug>` and PR each. `--once`: one item. |
| `saw autopilot --install-schedule` | Prints the Task Scheduler / cron line (doesn't register it). |

The queue is a Markdown list you own; only `approved` items run:

```markdown
- [approved] csv-export: CSV export on the reports page
- [proposed] audit-log: waits for you
- [approved] csv-import: CSV import, after the export
  - tier: standard
  - needs: csv-export
  - accept: a 10k-row file imports in under 5s
  - adr: docs/decisions/0007-csv.md
```

Optional indented sub-lines: `tier`, `needs` (comma list), `accept` (repeatable) and `adr`. An item runs only after every `needs` item finished with a PR; one whose dependency was parked, is missing or isn't approved is skipped (not a failure), and a dependency cycle stops the run. When a dependency's `autopilot/<slug>` branch isn't merged into the base branch yet, the item is cut from that branch (the most recent one if several) and its PR targets it; the chosen base is saved in `.saw/autopilot.json` so a resume uses the same one. `status` and `--dry-run` print the order, each item's base branch and why any item is skipped.

The runner never approves items, edits the queue, merges, pushes to the base branch or deploys. It pushes an item's branch and opens its PR only when `autonomy.actions.open_pr`, `autonomy.actions.push` and `safety.push` are all `allow`. It stops on an empty queue, `max_total_usd` spent, `max_failures` in a row, a weakened `[safety]` setting (other than `safety.push`), or a `.saw/STOP` file. On a usage limit it saves state to `.saw/autopilot.json`, waits (up to `max_wait`) and resumes. Check your Claude plan's terms before running it unattended; API billing with the USD caps is the predictable option.

## Hooks

Claude Code runs these from the plugin's `hooks/hooks.json`; you don't call them yourself. `saw doctor --hooks` runs each once and prints its time in ms. The guard answers plain `Read`, `Grep` and `Glob` calls before loading the CLI; calls that name `.env*`, `.saw` or the signing key take the full guard.

| Command | Event | What it does |
|---|---|---|
| `saw guard` | PreToolUse | Enforces `[safety]` and `[autonomy]` on shell commands and edits, and `models.roles` on saw agent calls. |
| `saw gate` | Stop | Blocks "done" until the tier's checks pass; blocks once if files changed with no task open. |
| `saw context` | UserPromptSubmit | `/compact` and handoff nudges, token-budget warnings, a router reminder when no task is open, MCP/skill suggestions. |
| `saw format-hook` | PostToolUse | Runs `checks.format` after each edit. |
| `saw session-hook` | PreToolUse | One session per unit (`[sessions]`); blocks `gh pr create` until a review session is recorded when `[review_session]` is on. |
| `saw failure-hook` | PostToolUseFailure | Logs failed tool calls to the event log; on a Figma MCP limit, points the agent at the browser. |
| `saw session-start` | SessionStart | Warns when the session's model isn't `models.roles.plan`; adds the about-me profile to the context. After a compact (`source: "compact"`) it puts the open task's state back: tier, playbook, phase, plan, checks still to run, reviewers to call, open findings. At startup it says once when a settings file uses old or deprecated keys (`saw migrate`). |
| `saw pre-compact` | PreCompact | Prints what the compaction summary must keep: the open task, its step and the open review findings (from failing signed verdicts). Silent with no task open; never blocks. |
| `saw subagent-hook` | SubagentStop | Reads the subagent's transcript for Edit/Write/MultiEdit/NotebookEdit targets in this repo: logs `subagent.edits` against the open task, or with no task open arms the same untasked-edit Stop check a main-session edit does. Never blocks. |
| `saw style-check` | Stop | Warns (`soft`) or asks for a rewrite (`hard`) when a reply is over the word cap. |

## Scopes

| Scope | File | `--scope` | Committed | Put here |
|---|---|---|---|---|
| default | built in | n/a | n/a | nothing; every key has one |
| global | `~/.saw/config.toml` (`$SAW_HOME`) | `global` | no | your preferences everywhere: style, vault path, names, Trail |
| business | `~/.saw/businesses/<id>/business.toml` | n/a (edit the file) | no | settings shared by one business's projects; applies only when `org.business = "<id>"` and the file's `projects = [...]` lists this project's path |
| project | `workflow.toml` | `project` (default) | yes | the team's checks, tiers, reviews, and guardrails that tighten |
| local | `workflow.local.toml` | `local` | no | your loosened guardrails and experiments for this repo |

Later layers win; `--set` beats all of them for one call. From `workflow.toml`, guarded keys (`safety.*`, `autonomy.*`, `features.worktrees`, `features.parallel_sessions`, `verify.require_review_evidence`, `verify.mode`, `enforcement`) are ignored when they loosen the default, and `safety.deny` entries are added, never removed. `knowledge.vault_path` and `release.names` are ignored from `workflow.toml`. `features.format_hook` only runs a `checks.format` command from your own layers.

## Configuration keys

**G** = guarded (tighten-only from `workflow.toml`), **P** = personal (global or local only).

### `[features]`

| Key | Default | Purpose |
|---|---|---|
| `features.grilling` | `true` | Clarifying questions before complex work. |
| `features.tdd` | `true` | Test-first step in task steps. With `tdd.mode = "hard"` and a `[checks].test` command, saw guard denies code edits (test files excepted) on standard-or-higher tasks in `tdd.playbooks` (default feature, foundation, integration, debug) until `saw run test` has failed since the task started. `"soft"` (default): the step only. |
| `features.code_review` | `true` | `code_review` in `[verify]`; off drops it. |
| `features.security_review` | `true` | `security_review` in `[verify]`; off drops it. |
| `features.verify_hook` | `true` | The gate and the no-task router reminder. |
| `features.budgets` | `true` | Token budget warnings per tier. |
| `features.compact_nudge` | `true` | `/compact` and handoff nudges. |
| `features.style_hook` | `true` | The reply word-cap check. |
| `features.format_hook` | `true` | Run `checks.format` after each edit. |
| `features.trail` | `false` | Add the Trail lookup step to tasks. Needs Trail installed. |
| `features.obsidian` | `true` | `saw vault sync` into the central vault. |
| `features.metrics` | `true` | Per-task metrics in `.saw/metrics.jsonl`. |
| `features.dashboard` | `true` | `saw dashboard`. |
| `features.retro` | `true` | `saw retro`. |
| `features.branch_guard` | `true` | Never work on `branch.base`: `saw task start` creates `<type>/<slug>` off `origin/<branch.base>` (or a worktree), and saw guard denies commits there and edits during a non-trivial task. |
| `branch.base` | `"main"` | The branch to branch off (global or project layer). |
| `branch.mode` | `"auto"` | `branch`, `worktree`, or `auto` (a worktree for complex and critical tasks when `features.worktrees` is on, a branch otherwise). |
| `features.advisor` | `true` | Turns on Claude Code's built-in advisor (`saw sync` writes `advisorModel`); standard-or-higher tasks owe an `advisor` check (`saw task record advisor pass`) before the PR. |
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
| `features.implementer` | `false` | Standard+ tasks: the session plans and reviews, the `implementer` agent writes code. |
| `features.about_me` | `true` | SessionStart adds the merged about-me profile to the context. |
| `features.recommend` | `true` | Suggest missing MCP servers and skills when a prompt needs them; Figma limit fallback. |
| `features.skill_finder` | `true` | `saw task end` suggests up to 3 skills that fit the finished task. |

`[recommend]`: `mode` (`auto` \| `manual`, default `auto`), `mcp` and `skills` (both `true`) turn either half off.

### `[project]`, `[routing]`, `[autonomy]`

| Key | Default | Purpose |
|---|---|---|
| `project.type` | `"web"` | `web`, `api`, `cli`, `lib`, `infra`. |
| `routing.default_tier` | `"auto"` | `auto` lets the router pick; or force a tier. |
| `routing.always_grill` | `["complex","critical"]` | Tiers that always get grilling. |
| `routing.trivial_max_files` | `3` | The tier floor: a task is at least `standard` once more files than this changed since it started. |
| `routing.trivial_max_lines` | `60` | Likewise for changed lines (added plus removed, new files counted). |
| `routing.critical_paths` | auth, secrets, migrations, `infra/`, `*.tf`, `.github/workflows/` globs | A changed path matching one makes the floor `critical`. Below the floor, the Stop gate and (verify.mode hard) the commit guard block until `saw task retier <tier>`. |
| `enforcement` | `"custom"` | Top-level preset for the six enforcement modes. `strict`: `routing.mode`, `verify.mode`, `tdd.mode`, `tokens.mode`, `style.mode` and `sessions.mode` all `hard`; `relaxed`: all `soft`; `custom`: each key decides. The preset wins over the keys, and `saw config show --resolved` lists them with source `enforcement=<preset>`. **G** (a committed `workflow.toml` can go `strict`, never `relaxed`) |
| `routing.auto` | `"open"` | With no task open in a saw project, the UserPromptSubmit hook classifies the prompt by fixed keyword and path rules (`RULES` in `cli/src/auto-route.ts`, no model call or network) into a tier and playbook; questions and other non-change prompts classify as none. `suggest`: the router nudge adds the proposed `saw task start` line. `open`: saw opens that task flagged provisional, and `verify.mode = "hard"` holds commits until `saw task retier <tier>` or `saw task start` confirms it; with `routing.mode = "soft"`, an edit made with no task open also opens a provisional standard / feature task, so the Stop gate doesn't block for untasked edits; under soft routing the Stop gate doesn't block a provisional task either (its status still shows, and `verify.mode = "hard"` still holds commits). `off`: neither. |
| `routing.mode` | `"soft"` | `hard` (needs `features.verify_hook`, a project with `workflow.toml`): an Edit/Write/MultiEdit/NotebookEdit of a file in the repo, or a write-shaped Bash command, with no task open opens a provisional standard / feature task and goes through, instead of being denied; the agent confirms or changes it with `saw task retier`, and commits stay held until it does. `.saw/`, `.claude/`, the repo's own top-level `plans/*.md` and paths outside the repo are exempt. `soft`: the router nudge and the Stop block only. Working-tree changes made without an edit tool (`sed -i`, redirects) are caught by the Stop block in both modes. |
| `autonomy.level` | `"propose"` | `suggest` (never acts), `propose` (asks before outward-facing actions), `act`. **G** |
| `autonomy.actions.commit` | `"ask"` | `never`, `ask` or `allow`. **G** |
| `autonomy.actions.push` | `"never"` | **G** |
| `autonomy.actions.open_pr` | `"ask"` | **G** |
| `autonomy.actions.add_dependency` | `"ask"` | **G** |
| `autonomy.actions.self_improve` | `"propose"` | How `retro` changes are handled. **G** |
| `autonomy.actions.edit_global` | `"never"` | Edits under `~/.claude` and `~/.saw`. **G** |
| `autonomy.actions.spawn_sessions` | `"ask"` | Starting other sessions. **G** |

### `[tokens]`, `[models]`, `[context]`, `[output]`, `[style]`

| Key | Default | Purpose |
|---|---|---|
| `tokens.mode` | `"soft"` | `soft` warns at the budget; `hard` stops at a safe point. |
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
| `context.autocompact` | `"inherit"` | Claude Code's own auto-compact, written by `saw sync`: `inherit` leaves `autoCompactEnabled` alone, `on`/`off` set it. Global layer: `saw sync --scope global` writes `~/.claude/settings.json`; else `.claude/settings.local.json`. |
| `context.autocompact_window` | `0` | Tokens (100000-1000000) for `autoCompactWindow`; `0` leaves it alone. |
| `output.quiet` | `true` | Passing checks print nothing; failures print their tail. |
| `output.max_lines` | `60` | Tail length on failure. |
| `output.full_logs` | `".saw/logs"` | Where full logs go. |
| `output.rewrite_commands` | `false` | Run a raw `[checks]` command as `saw run <check>`. |
| `style.tone` | `"normal"` | `normal`, `structured`, `detailed`, `verbose`. |
| `style.max_words` | `250` | Prose word cap (code blocks don't count). |
| `style.by_tier.<tier>` | `80` / `0` / `0` / `600` | Cap per tier; `0` uses `max_words`. |
| `style.mode` | `"soft"` | `soft` warns; `hard` asks for a rewrite. |

### `[checks]`, `[verify]`

| Key | Default | Purpose |
|---|---|---|
| `checks.<name>` | none (`dep_audit` set by `saw init`) | Command for a mechanical check: `test`, `lint`, `typecheck`, `format`, `e2e`, `dep_audit`, or your own. |
| `verify.<tier>.run` | see [tiers](#tasks-and-verification) | Checks the tier requires. |
| `verify.<tier>.extends` | complex: `standard`; critical: `complex` | Inherit another tier's checks. |
| `verify.mode` | `"soft"` | `hard` (needs `features.verify_hook`, a saw project with an open task): saw guard denies `git commit`, `git push` and `gh pr create` until the task is `Verified` and not below its tier floor, naming the failed and not-run checks. `soft`: only the Stop gate. With no task open, the same commands are denied while the working tree has changes (staged or not, untracked included) that the last `Verified` task close didn't record; a clean tree, or one matching that record, goes to the other rules, so closing a task unverified with `saw task end --reason` no longer lifts the hold. **G** (a committed `workflow.toml` can go hard, never soft) |
| `verify.allow_unconfigured` | `[]` | Required mechanical checks that may have no `checks.<name>` command without blocking `Verified` (shown as skipped). Any other required check with no command makes the task `Not verified` ("not configured"). `saw config set verify.*` from the agent asks you first. |
| `verify.require_review_evidence` | `"off"` | `off`; `agent` (a reviewer report via `--report`, or a review session); `review_session` (only a signed `saw review-session run`); `signed` (only a reviewer subagent's signed verdict; the `automation = "auto"` default, see [below](#automation-baseline-keys-200-beta1)). **G** |

### `[sessions]`, `[review_session]`, `[audit]`

| Key | Default | Purpose |
|---|---|---|
| `sessions.new_per` | `["phase","stage","feature"]` | Unit kinds that get their own session; `[]` = off. |
| `sessions.mode` | `"soft"` | `soft` warns; `hard` blocks until a handoff is written. |
| `review_session.enabled` | `false` | Independent review before a unit's PR. |
| `review_session.when` | `["feature","phase","stage"]` | Unit kinds reviewed. |
| `review_session.mode` | `"both"` | `grill`, `audit` or `both`. |
| `review_session.budget_by_tier.<tier>` | `0` / `40000` / `80000` / `150000` | Reviewer token budget; `0` skips the tier. |
| `audit.auditors` | `["appsec-review","dependency-audit-rules","web-quality-audit"]` | Skills to run; third-party ones must be pinned in `deps.lock.toml`. |
| `audit.triggers` | `["critical","hardening","audit"]` | Tiers or playbooks that trigger them. |
| `audit.token_budget` | `100000` | Budget per audit. |

### `[autopilot]`

| Key | Default | Purpose |
|---|---|---|
| `autopilot.enabled` | `false` | Opt in. Set in local. |
| `autopilot.queue` | `"docs/plans/queue.md"` | The queue file. |
| `autopilot.per_item_usd` | `5` | Cap per item. |
| `autopilot.max_total_usd` | `30` | Cap per run. |
| `autopilot.max_failures` | `2` | Consecutive failures before it stops. |
| `autopilot.max_wait` | `"6h"` | Longest wait on a usage limit. |
| `autopilot.resume_on_limit` | `true` | Resume the same session after a limit. |
| `autopilot.auto_approve_tiers` | `[]` | `[proposed]` items whose `tier:` is listed run as approved. Allowed: `trivial`, `standard`; `complex` and `critical` are ignored with a warning. An item without a tier is never auto-approved, and only an item already committed as `[proposed]` on the base branch (with the tier it has there) counts, so a session can't queue and run its own work. |

### `[plan]`

| Key | Default | Purpose |
|---|---|---|
| `plan.max_usd` | `3` | Cap for the `saw plan` session, in dollars. |

### `[knowledge]`, `[release]`, `[agents]`, `[logging]`, `[dashboard]`

| Key | Default | Purpose |
|---|---|---|
| `knowledge.store` | `"repo"` | `repo`, `vault` or `both`. |
| `knowledge.vault_path` | `""` | Absolute path to your central vault. **P** |
| `release.names` | `[]` | Extra names of yours for `saw sanitize`. **P** |
| `release.flow` | `"main"` | `main`: `saw release` runs on `main` and tags. `release-branch`: cut on `release/vX.Y.Z` or `hotfix/*`, tag `main` after the merge with `saw release tag`. |
| `agents.enabled` | `["claude"]` | Agents checked by `saw agents check`: `claude`, `codex`, `cursor`, `gemini`. |
| `logging.enabled` | `true` | Event log in `.saw/events.jsonl`. |
| `logging.level` | `"info"` | `debug`, `info`, `warn`. |
| `dashboard.panels` | all nine | `outcomes`, `first_pass_rate`, `findings_by_category`, `rework`, `cost_per_task`, `promotion_effect`, `adoption`, `events`, `autopilot`. |
| `dashboard.port` | `4173` | `--serve` port on 127.0.0.1. |
| `dashboard.events_limit` | `50` | Events shown in the timeline. |
| `dashboard.output` | `".saw/dashboard.html"` | Static page path. |
| `dashboard.obsidian_note` | `""` | Also write the panels as Markdown here. |

### `[repo]`

| Key | Default | Purpose |
|---|---|---|
| `repo.enabled` | `false` | Allow `saw repo apply`. |
| `repo.merge.squash` / `merge_commit` / `rebase` | `true` / `false` / `false` | Allowed merge methods. |
| `repo.merge.delete_branch_on_merge` | `true` | |
| `repo.merge.auto_merge` | `false` | |
| `repo.protect.branch` | `"main"` | Protected branch, also the base for autopilot. |
| `repo.protect.require_pr` | `true` | |
| `repo.protect.required_approvals` | `1` | |
| `repo.protect.required_checks` | `[]` | Status checks required before merge. |
| `repo.protect.block_force_push` | `true` | |
| `repo.security.secret_scanning` / `push_protection` / `dependabot_alerts` / `dependabot_fixes` | `true` | |
| `repo.labels` | `["tier:trivial", ...]` | Labels to create. |

### `[retro]`, `[evals]`, `[deps]`, `[safety]`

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
| `safety.deny` | `["rm -rf","git push --force","git push -f","curl \| sh"]` | Denied commands; spellings are normalised. Project entries are added. **G** |

### Automation baseline keys (2.0.0-beta.1)

`automation` sets the `auto` column as presets; a key set in the same layer wins, and from a committed `workflow.toml` the preset can't loosen a guarded key.

| Key | Default (`auto`) | `assisted` | Purpose |
|---|---|---|---|
| `automation` | `"auto"` | | `auto`, `assisted` (v1's soft defaults) or `manual` (also `routing.auto = "off"`). `SAW_AUTOMATION` moves the built-in default. |
| `routing.auto` | `"start"` | `"open"` | `start`: a code prompt opens a full task from the rules classifier (silent on questions, chat and plan mode) and fast-forwards first. |
| `branch.types` | `feat fix hotfix plan docs refactor test chore ci perf build revert release` | same | Prefixes a branch name may use. `saw sync` writes them into the global CLAUDE.md between `<!-- saw:branch-types -->` markers (global layer only). |
| `branch.enforce_names` | `true` | `false` | Guard denies creating or pushing a branch whose name isn't `<type>/<description>`. The default branch (`main`, `master`, a literal `branch.base`) is exempt. |
| `branch.base`, `repo.protect.branch` | `"auto"` | `"main"` | `auto`: `gh repo view`, then `origin/HEAD`, then `main`, then `master`; cached in `.saw/base.json` for a day. |
| `branch.fast_forward` | `true` | `false` | Fetch and fast-forward at task start when the tree is clean; never rebases. |
| `trail.mode` | `"hard"` | `"soft"` | `hard`: raw grep, rg, cat, `sed -n` and head on source are denied until a trail call has run in the task. |
| `verify.require_review_evidence` | `"signed"` | `"off"` | `signed`: only a reviewer subagent's verdict, signed by the SubagentStop hook (`.saw/signed-reviews.jsonl`, HMAC with the machine's review key), passes a review check, and only for the tree it reviewed (the git tree of HEAD plus every change, so committing the reviewed change keeps it valid and any later edit makes it stale); the main session's `saw task record code_review` is refused. **G** |
| `verify.max_review_rounds` | `2` | `0` (no cap) | Signed verdicts a reviewer may give on one task without a pass. At the cap its check is "review cap reached": the Stop gate no longer blocks on it, and commit or push asks you, listing the open findings, instead of denying. Other missing checks still hold the work. Set your own cap with `saw config set verify.max_review_rounds <n>` in `~/.saw/config.toml` or `workflow.local.toml`; a committed `workflow.toml` can raise it or turn it off (`0`), never lower it. |
| `verify.stop_block_cap` | `3` | `0` | Stop blocks in a row before Claude Code lets the agent stop; `saw sync` writes `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` (0 leaves Claude Code's default, and a value you set by hand is kept). |
| `autonomy.actions.commit`, `autonomy.actions.push`, `safety.push` | `"allow"` | v1 levels | Commit and push without asking, only to a convention-named branch that isn't the base; force, `+refspec` and `--mirror` are denied, tags and branch deletes ask. `saw sync` writes the Claude Code rules: allow `git commit`/`git push`, ask `gh pr create`, deny force-push, merge and publish (tracked in `.saw/permission-rules.json`). **G** |
| `models.roles.implementer.<tier>`, `models.roles.reviewer.<tier>`, `models.roles.second_opinion.critical` | mid/mid/strong/strong; strong for every reviewer; mid | v1 roles | D28 pairing: the stronger model goes where mistakes cost most. |
| `budgets.task.<tier>`, `budgets.daily_usd`, `budgets.max_turns` | 1/5/15/30, 50, 200 | 0 (no cap) | Caps for headless runs (autopilot passes `--max-turns` and the per-item cap). |
| `features.insights` | `true` | same | Sets `features.retro`, `features.metrics` and `features.audit`. |
| `features.context` | `true` | same | Sets `features.style_hook`, `features.compact_nudge` and `features.budgets`. |
| `features.recommend` | `true` | same | Also sets `features.skill_finder`. |
| `pipeline.stages` | `["grill","skills","docs"]` | same | Optional task stages; each sets the old toggle (`grilling`, `task_skills`, `docs_step`). |
| `features.obsidian`, `features.about_me`, `features.advisor` | `false` | `true` | Opt-in under `auto`: these move out to mods. |

Commands added with it:

| Command | What it does |
|---|---|
| `saw task reclassify --tier <t> --playbook <p>` | Fixes the tier or playbook of a task opened from the prompt, once per task. |
| `saw task waive <review> --reason "<why>"` | **Owner only.** Skips one review (`code_review`, `security_review`, `scope_review`, `data_review`, `port_review`) on the open task. The record is signed with the review key (`.saw/review-waivers.jsonl`), so a hand-written line doesn't count, and the guard denies the command to the agent: run it yourself in your own terminal. The waiver and reason show in `saw task status` and `saw task report`. To change reviews for every task instead, set `verify.max_review_rounds` or `verify.require_review_evidence` in `~/.saw/config.toml` or `workflow.local.toml`. |
| `saw task start ... --port-from <repo>` | Names the source repo the work ports from; adds `port-reviewer` to the reviewers. |
| `saw doctor` (plugin version) | Warns when the installed plugin snapshot differs from its marketplace source or from this `saw`, with the fix: `claude plugin marketplace update sams-agentic-workflow`, then `claude plugin update`, then restart. Session start says the same once. |
| `saw doctor --fix [--untrack]` | `--fix` repairs `.gitignore`; with `--untrack` (ask the user first) it also runs `git rm -r --cached .saw`. |
| `saw migrate [--dry-run] [--global]` | Rewrites merged settings in `workflow.toml` and `workflow.local.toml` (`--global`: `~/.saw/config.toml` too): agreeing `retro`/`metrics`/`audit` become `features.insights`, `style_hook`/`compact_nudge`/`budgets` become `features.context`, `skill_finder` folds into `features.recommend`, and `grilling`/`task_skills`/`docs_step` become `pipeline.stages`. Groups that disagree are kept and named. Deprecated settings (`features.implementer`, `review_session.enabled`, `verify.require_review_evidence = "review_session"`) are named, not rewritten. Comments survive. |

Reviewer agents (`agents/`): `code-reviewer`, `security-reviewer` (OWASP Top 10:2025, plus ASI01–05 when prompts, tools or agents change), `scope-reviewer`, `data-reviewer` and `port-reviewer`. Each is read-only (Read, Grep, Glob, Bash for tests; Edit and Write disallowed), runs the relevant tests, and ends with a JSON verdict `{verdict, findings:[{severity, confidence, file, line, evidence}]}`; findings under 80 confidence are dropped.

Deprecated, removed in plan 03: `saw split` and `saw review-session` (both print a notice), `[review_session]`, and the implementer agent.

Environment variables: `SAW_HOME` (moves `~/.saw`), `SAW_NO_PLUGIN` (skip plugin steps in bootstrap and doctor), `CLAUDE_CONFIG_DIR` (where bootstrap writes instead of `~/.claude`).

### `[org]` keys (2.0.0-beta.2)

The org kernel ([plan 01](plans/v2/01-org-kernel.md)). With `org.enabled = false` (the default) and `SAW_ROLE` unset, every code path is v1's.

| Key | Default | What it does |
|---|---|---|
| `org.enabled` | `false` | Each new task is written as a work item: `task.process` (from `org.default_process`) and `task.role` (`solo`). |
| `org.business` | `""` | The business this project belongs to (`^[a-z][a-z0-9-]{0,63}$`). Its `~/.saw/businesses/<id>/business.toml` is a layer between global and project, but only when that file's `projects` lists this project's path; otherwise it's ignored with a warning. `saw explain` shows the business row. |
| `org.default_team` | `""` | The team new work items go to, recorded as `task.team`. Empty: none. |
| `org.default_process` | `"sdlc-v1"` | The process new work items follow. `sdlc-v1` (built in, `packages/org/templates/processes/`) is the v1 tier paths. |

Identity: `SAW_ROLE=<id>` in the environment of the Claude Code process (read by the guard hook, not from the command) applies that role's grants. A role's `autonomy.*` levels and `paths.write` globs intersect with the settings layers and can only tighten them: a role granting `push: auto` under `autonomy.actions.push = "ask"` resolves to `ask`. Globs that leave the project are dropped, and `[safety]` deny rules and the settings-file edit guard still apply: a role can add a denial but never lift one. An unknown `SAW_ROLE`, or one with a role file that fails to parse in any scope, denies anything that changes files. A shell write under a role with a restricted `paths.write` asks. `paths.read` is parsed but not enforced yet. Role, team and process files over 64 KB, or with unknown or prototype keys, or whose `id` doesn't match the file name, are rejected; a process has at most 100 stages. Schemas: `packages/org/schema/role.schema.json`, `team.schema.json`, `process.schema.json`. The org is an opt-in module (ADR 0005): `saw org enable` turns it on; with it off, a set `SAW_ROLE` denies file changes.

### `[bus]` and `[board]` keys (2.0.0-beta.3)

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

### Dispatcher keys (2.0.0-beta.4)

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

## Optional extras

Install the dependency first, then turn the flag on and run `saw sync`.

**Trail** (`features.trail`): see the [README](../README.md#trail-strongly-recommended).

**unslop** (`features.unslop`), at the pinned commit:

```bash
git clone https://github.com/heydamir/unslop ~/.claude/skills/unslop
git -C ~/.claude/skills/unslop checkout 1d13095e4bef6ad6c74f1dd828d84c4ba309a4dc
saw config set features.unslop true
saw sync
```

**brag** (`features.brag`). It renders with Hyperframes; its own instructions run `npx hyperframes` unpinned, so install a fixed version and prefer `bunx hyperframes@<version>`. Optional: `uv` and Python for beat analysis.

```bash
git clone https://github.com/latent-spaces/brag ~/.claude/brag-src
git -C ~/.claude/brag-src checkout 669ab9286aa28b6c3ee30e75f181ee74319d012a
cp -r ~/.claude/brag-src/skills/brag ~/.claude/brag-src/skills/brag-slim ~/.claude/skills/
saw config set features.brag true
saw sync
```

**agent-browser** (no flag). A browser CLI for the `ui-verifier` agent where the host has no browser tools: plain `claude` in a terminal, or CI. The agent uses it when it's on PATH. Pin a version:

```bash
bun add -g agent-browser@0.41.1
agent-browser install
```

`agent-browser install` downloads Chrome for Testing.

**GitHub settings**: `saw config set repo.enabled true`, review `saw repo plan`, then `saw repo apply --yes`.

### Mod: prompt-band

`mods/prompt-band/` draws a row above the prompt with Improve, Compact and Write handoff note buttons, and the spend: `$x task · $y session` while a saw task is open, `$y session` otherwise. Below it, the task state: `saw: no task open` in a saw project, else `saw: <tier> · <playbook> · <label>` (the label from `.saw/status.json` when it belongs to the open task).

| Option | Default | Meaning |
| --- | --- | --- |
| `compactAtPct` | `50` | Context fill at which the Compact button appears |
| `budgetUsd` | `0` | Per-task budget: a toast at 80% and once past it, and the cost turns yellow then red. `0` shows the cost without warnings |

### Mod: secrets-redactor

`mods/secrets-redactor/` is a Claude Code mod that keeps secrets out of the model's context. Load it with `claude --plugin-dir mods/secrets-redactor`.

- **Redact.** Tool output is scanned for secrets, email addresses and IPv4 addresses. Each value is replaced with a placeholder such as `«SECRET_1»`, `«EMAIL_2»` or `«IP_3»`. The same value keeps the same placeholder for the whole session. Secrets covered: AWS, GitHub, Anthropic, OpenAI, Stripe and Slack keys and tokens, JWTs, private key blocks, passwords in connection strings, and random-looking `KEY=` / `token:` values. The placeholder map lives only in session state. The mod never logs it or writes it to disk.
- **Restore.** Placeholders in a tool call's input are swapped back for the real values before the tool runs, so commands and edits still work.
- **Guard.** A Write, Edit or MultiEdit that would hardcode a new secret is denied, and the model is told to use an environment variable and an `.env.example` placeholder instead. `.env` files are exempt. Every hit shows a toast. The note about placeholders is added to the model's context once per session, on the first result where something was hidden; results with nothing hidden get no note.
- **False positives.** Git SHAs, hex digests, UUIDs, version numbers, loopback addresses, paths and plain words are left alone. A `KEY=` value has to be a random-looking literal (mixed character classes and high entropy) before it counts. Code is never a secret: calls (`randomBytes(32)`), generics and indexes (`Record<string, string>`), member chains (`config.apiKey`) and names made of words (`computeCacheKey`, `ANTHROPIC_API_KEY`) are left alone, in tool output and in the edit guard. A variable whose name contains "key" or "token" only matters when its value is such a literal.

| Option | Default | Meaning |
| --- | --- | --- |
| `secrets` / `emails` / `ips` | `true` | Turn each category on or off |
| `allowlist` | example.com, noreply, `git@` | Comma-separated regexes. A value matching any of them is never redacted |
| `onSecret` | `redact` | `redact` hides secrets. `warn` flags them without hiding. `stop` hides them, then blocks tool calls and holds prompts until you send `!secrets-ok` (optionally followed by your prompt) |
| `blockHardcoded` | `true` | Deny edits that hardcode a secret |

An errored tool result is redacted too, and comes back to the model as a refusal. In `stop` mode, only a secret not seen earlier in the session halts work. Limitation: a placeholder restored into a tool call's input becomes the real value in the input the tool runs with, so the session transcript may store it there.

## Recipes

Mix freely. Anything that loosens a guardrail goes in `--scope local` or `--scope global`. Afterwards run `saw doctor`, and `saw sync` if you changed features or models. The four whole [profiles](#profiles) (`saw profile apply`) cover faster solo work, teams, maximum safety and automation.

**Everyday** (a new project, sensible defaults):

```bash
saw init
saw config set checks.test "bun test"
saw config set checks.lint "bun run lint"
saw config set checks.typecheck "bunx tsc --noEmit"
saw config set checks.format "bunx prettier --check ."
saw doctor --hooks
```

If a tier needs a check you don't have yet, remove it for this project: `saw config set verify.critical.run '["dep_audit","threat_model","rollback_plan"]'`.

**Faster development** (your own project; the gate still checks the work), or `saw profile apply solo`:

```bash
saw config set autonomy.actions.commit allow --scope local
saw config set features.grilling false --scope local
saw config set routing.always_grill '["critical"]' --scope local
saw config set style.tone structured --scope global
```

**Low tokens:**

```bash
saw config set models.mode routed
saw config set output.max_lines 30
saw config set output.rewrite_commands true
saw config set context.suggest_compact_at '[0.4,0.6]'
saw config set tokens.mode hard
saw config set style.max_words 150 --scope global
saw config set features.trail true --scope local       # with Trail installed
saw config set features.implementer true
saw config set models.roles.implement mid
saw config set sessions.mode hard
saw sync
```

Check the effect after a few tasks with `saw dashboard` (tokens per task by tier).

**Maximum safety**, or `saw profile apply strict` (all of these tighten, so they belong in `workflow.toml`):

```bash
saw config set autonomy.level suggest
saw config set tokens.mode hard
saw config set routing.always_grill '["standard","complex","critical"]'
saw config set review_session.enabled true
saw config set verify.require_review_evidence review_session
saw config set sessions.mode hard
saw config set safety.deny '["rm -rf","git push --force","git push -f","curl | sh","terraform destroy","kubectl delete"]'
```

**Stronger verification:**

```bash
saw config set verify.require_review_evidence agent
saw config set review_session.enabled true
saw config set models.roles.review strong
saw config set checks.e2e "bunx playwright test"
saw config set verify.standard.run '["format","lint","typecheck","test","e2e","code_review","security_review","docs"]'
```

**Team**, or `saw profile apply team`: commit `workflow.toml` with review sessions and `[repo]`; each developer loosens `commit` in their own `workflow.local.toml`.

```bash
saw config set review_session.enabled true
saw config set repo.enabled true
saw repo plan
saw init --agents codex,cursor,gemini
saw config set agents.enabled '["claude","codex","cursor","gemini"]'
saw agents check
```

Keep shared rules in `AGENTS.md` (every agent reads it) and Claude-only notes in `CLAUDE.md`.

**Parallel agents:**

```bash
saw config set features.worktrees true
saw config set features.parallel_sessions true --scope local
saw config set autonomy.actions.spawn_sessions ask --scope local
saw config set review_session.enabled true
saw config set review_session.mode both
saw sync
```

**Automated tasks**, or `saw profile apply autopilot`:

```bash
saw config set autopilot.enabled true --scope local
saw config set autonomy.actions.commit allow --scope local   # headless sessions can't answer "ask"
saw config set checks.format "bunx prettier --write ." --scope local
saw autopilot status
saw autopilot --once
```

To let it push branches and open PRs, also set `safety.push`, `autonomy.actions.push` and `autonomy.actions.open_pr` to `allow` with `--scope local`.

**UI and design** (install the skills first, see [Optional extras](#optional-extras)):

```bash
saw config set features.unslop true
saw config set features.brag true
saw sync
```

The `design` playbook uses the `ui-verifier` agent to check changes in a real browser at mobile and desktop widths. Outside the desktop app, install [agent-browser](#optional-extras) so it has one.

**Knowledge and Trail:**

```bash
saw config set features.trail true --scope local
saw config set knowledge.vault_path "/absolute/path/to/vault" --scope global
saw config set knowledge.store both
saw config set dashboard.obsidian_note docs/metrics.md
saw vault sync --dry-run
saw memory lint
```

## Profiles

`saw profile list`, `show` and `apply` read the sections below, so what you see here is what gets applied. Each block names the file it merges into. A profile that loosens guardrails puts those keys in `workflow.local.toml` or `~/.saw/config.toml`, because `workflow.toml` can only tighten them. Apply with `saw profile apply <name> --dry-run`, then without `--dry-run`, then `saw doctor`. Keys a profile leaves out keep their values. Don't paste a block whole into a file `saw init` wrote: TOML rejects a table defined twice.

## Solo: your own projects, moving fast

You're the only one committing, and you review your own PRs. The agent commits on its branch without asking; pushing, PRs and new dependencies still ask.

`workflow.local.toml` (or `~/.saw/config.toml` for every project):

```toml
[autonomy.actions]
commit = "allow"
add_dependency = "ask"
open_pr = "ask"

[features]
grilling = true          # still ask the questions on complex work
worktrees = true

[tokens]
mode = "soft"

[style]
tone = "normal"
max_words = 200
```

`workflow.toml` (committed):

```toml
[review_session]
enabled = false          # turn on for bigger features

[sessions]
mode = "soft"
```

## Team: a shared repo with PR review

Defaults that keep the team's history clean: the agent asks before committing, never pushes, and every unit gets an independent review before its PR.

`workflow.toml` (committed):

```toml
[autonomy]
level = "propose"

[autonomy.actions]
commit = "ask"
push = "never"
open_pr = "ask"
add_dependency = "ask"
spawn_sessions = "ask"

[review_session]
enabled = true
when = ["feature", "phase", "stage"]

[sessions]
mode = "soft"
new_per = ["phase", "stage", "feature"]

[repo]
enabled = true           # then: saw repo plan, saw repo apply --yes

[repo.protect]
branch = "main"
require_pr = true
required_approvals = 1
```

Each developer can still loosen `commit` in their own `workflow.local.toml`.

## Strict: critical systems, regulated code, or a repo you don't trust yet

Nothing outward-facing without a human, budgets enforced, every unit reviewed in its own session.

`workflow.toml` (committed; all of these tighten, so they apply):

```toml
[autonomy]
level = "suggest"        # the agent proposes; you run commits, pushes and PRs

[autonomy.actions]
commit = "never"
push = "never"
open_pr = "never"
add_dependency = "never"
spawn_sessions = "never"
edit_global = "never"

[features]
parallel_sessions = false
code_review = true
security_review = true

[routing]
always_grill = ["standard", "complex", "critical"]

[tokens]
mode = "hard"

[review_session]
enabled = true
mode = "both"

[verify]
require_review_evidence = "review_session"   # a review pass needs a saw review-session report

[sessions]
mode = "hard"

[safety]
deny = ["rm -rf", "git push --force", "git push -f", "curl | sh", "terraform destroy", "kubectl delete"]
```

Add to `[checks]` and `[verify]` whatever your compliance needs (e2e, `dep_audit`, a licence scan).

## Autopilot: an approved queue, unattended

For working through planned items overnight. Starts from Solo or Team; never merges whatever you set.

`workflow.local.toml` (yours: it spends your money):

```toml
[autopilot]
enabled = true
queue = "docs/plans/queue.md"
per_item_usd = 5
max_total_usd = 30
max_failures = 2
max_wait = "6h"
resume_on_limit = true
auto_approve_tiers = ["trivial", "standard"]   # [proposed] items with these tiers run unapproved

[autonomy.actions]
commit = "allow"         # headless sessions can't answer an "ask"
# To have the runner push each finished item's branch and open its PR, also
# uncomment these and safety.push below. Otherwise finished branches wait for you.
# open_pr = "allow"
# push = "allow"

[safety]
# push = "allow"
```

Then `saw autopilot status`, and `saw autopilot --once` for a first run you watch.
