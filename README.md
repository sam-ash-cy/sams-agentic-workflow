<p align="center"><img src="assets/banner.svg" alt="sams-agentic-workflow" width="800"></p>

<p align="center">
  <a href="https://github.com/sam-ash-cy/sams-agentic-workflow/releases"><img src="https://img.shields.io/github/v/release/sam-ash-cy/sams-agentic-workflow?sort=semver" alt="release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-d97757" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/runs%20on-bun-black" alt="runs on bun">
</p>

# sams-agentic-workflow

#THIS WORKFLOW IS IN EARLY DEVELOPMENT. EXPECT ISSUES. I AM IN THE PROCESS OF A COMPLETE OVERHAUL. STAY TUNED.

**Make your coding agent prove it's done.** A Claude Code plugin that sizes every task by risk, blocks "done" until real checks pass, and enforces your guardrails with hooks, not polite instructions.

<p align="center"><img src="assets/demo.svg" alt="A task routed as standard, a force push blocked by the guard, then the gate holding 'done' until the test and code review pass" width="800"></p>

## Install

**Prerequisites:** [bun](https://bun.sh) 1.3+, git and [Claude Code](https://claude.com/claude-code). Recommended: [`gh`](https://cli.github.com) 2.94+ (PRs, `saw repo`, autopilot) and [gitleaks](https://github.com/gitleaks/gitleaks) (without it the pre-commit hook skips the secret scan with a one-line note). Optional but strongly recommended: [Trail](#trail-strongly-recommended). Details: [docs/STARTUP.md](docs/STARTUP.md#prerequisites).

The plugin's hooks call `saw`, so `saw` must be on your PATH. Clone, add `bin/` to PATH, run the bootstrap (it installs the plugin), then let `/workflow-setup` guide the rest.

macOS / Linux:

```bash
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git ~/sams-agentic-workflow
export PATH="$HOME/sams-agentic-workflow/bin:$PATH"   # also add to ~/.bashrc or ~/.zshrc
saw doctor --no-plugin
sh ~/sams-agentic-workflow/bootstrap.sh
```

Windows: the PowerShell commands are in [docs/STARTUP.md](docs/STARTUP.md#1-clone-and-put-saw-on-your-path).

Then, in Claude Code, run `/workflow-setup`. It checks the install and walks you through global and project setup; `/workflow-setup full` lists every setting to turn on or off. `/dashboard-pane` shows and switches every setting in a pane beside the chat (installed by default with the setup). Upgrading from 1.x: [docs/how-to/upgrade-v2.md](docs/how-to/upgrade-v2.md).

## Why it's different

Coding agents treat a typo and a payment migration the same way, say "done" before anything ran, and follow your rules only while they remember them. saw fixes that:

- **Effort matches risk.** A trivial fix runs the tests and stops. A critical change gets grilling, a plan, reviews and a threat model.
- **"Done" means verified.** A Stop hook reads the recorded check results, not the agent's summary, and blocks until they pass.
- **Guardrails that hold.** Pushes, deletes, deploys, secrets and new dependencies are checked by a hook before they run. A cloned repo's config can tighten them but never loosen them.
- **Cheaper sessions.** Token budgets per tier, quiet check output, compact and handoff nudges, and a model picked per agent role.
- **It learns.** Every task's outcome is logged; `saw retro` turns checks that keep failing into concrete fix proposals.

## Core features

| | What you get |
|---|---|
| **Router** | every task gets a tier (trivial → critical) and a playbook (feature, debug, design, …) with its own steps |
| **Gate** | "done" is blocked until that tier's checks (tests, lint, reviews) are recorded as passing |
| **Guard** | every shell command and edit is checked against your safety and autonomy rules first |
| **Reviews** | code, security, architecture and UI review agents, plus an advisor consult, on standard+ work |
| **Test-first** | code edits can wait for a failing test |
| **Token control** | per-tier budgets, cost shown above the prompt, auto-compact and handoff to a fresh session |
| **Sessions** | branch guard, a worktree per complex task, and `saw split` to run plan stages in parallel |
| **Dashboard pane** | `/dashboard-pane` opens settings, mods and projects in a pane beside the chat; installed by default |
| **Metrics + retro** | per-task outcomes, proposals from repeated failures, and a local dashboard (`saw dashboard --serve`) that lists your projects and edits their settings and mods |
| **Planner** | `saw plan "<goal>"` drafts ADRs, a roadmap and `[proposed]` queue items for you to approve |
| **Autopilot** | an approved queue worked through headlessly, one session and PR per item; `needs:` stacks dependent items on each other's branches |

**45+ features and 10 mods (`dashboard-pane` on by default), every one switchable globally, per project, or just for you.** See the [full feature list](docs/FEATURES.md).

**One agent by default.** saw manages a single agent's project lifecycle. Running a team of agents (roles, teams, processes) is a separate opt-in module in this repo, `saw-org`, released with saw: `saw org enable` turns it on. With it off, none of its code loads. See [ADR 0005](docs/decisions/0005-core-lifecycle-org-module.md).

## Configure it your way

Four layers, later ones win: built-in defaults → global (`~/.saw/config.toml`) → project (`workflow.toml`, committed) → local (`workflow.local.toml`, yours only).

```bash
saw config set features.tdd false --scope global      # all your projects
saw config set features.brag true                     # this repo, for the team
saw explain features.tdd                              # who set it, and why
saw profile apply solo                                # or team, strict, autopilot
```

Or ask in plain words: the `saw-settings` skill grills you briefly and writes the right layer.

## How it works

The `router` skill picks the tier and playbook, and `saw task start` prints the steps and required checks. The agent runs them with `saw run` and records reviews with `saw task record`. The gate and guard hooks enforce the rest.

```mermaid
flowchart LR
    P["Prompt"] --> R["router skill<br/>tier + playbook"]
    R --> S["saw task start<br/>steps + required checks"]
    S --> W["plan, implement<br/>guard hook on every tool call"]
    W --> C["saw run / saw task record"]
    C --> G{"gate<br/>Stop hook"}
    G -->|"checks missing or failing"| W
    G -->|"all pass"| D["report: Verified"]
    D --> M["saw task end<br/>metrics"]
    M --> T["saw retro<br/>proposals"]
```

## Docs

- [STARTUP.md](docs/STARTUP.md): setup with an agent or by hand, updating, release channels, uninstalling
- Upgrading from 1.0.1: hard `routing.mode` and `verify.mode` are new and opt-in, and checks with no command no longer pass; see [Upgrading to 1.0.2](docs/STARTUP.md#upgrading-to-102-hard-enforcement-is-opt-in) for how to turn them on
- [FEATURES.md](docs/FEATURES.md): every feature and mod, its default, and the key that controls it
- [COMMANDS.md](docs/COMMANDS.md): every command, setting and recipe
- [CHANGELOG.md](CHANGELOG.md)

## Trail (strongly recommended)

[Trail](https://www.npmjs.com/package/@trailhq/trail-code) builds a code map of the repo, so the agent finds code with ranked lookups and file skeletons instead of reading whole files. It cuts tokens noticeably on anything beyond a small repo. saw doesn't bundle it.

```bash
bun add -g @trailhq/trail-code          # or: npm install -g @trailhq/trail-code --ignore-scripts
trail init --agents claude              # in each repo
saw config set features.trail true --scope local
```

`features.trail` only adds "trail ask/skeleton before reading code" to each task's steps, so install Trail first. Without it, `saw outline <file>` gives signatures with line numbers.

## Third-party skills

saw doesn't copy these into the repo. They are pinned by commit in `deps.lock.toml` and keep their own licences:
- [mattpocock/skills](https://github.com/mattpocock/skills) (MIT), installed as a companion plugin
- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0), optional UI polish (`features.unslop`)
- [brag](https://github.com/latent-spaces/brag) by Shunit Haviv Hakimi (MIT), optional launch videos (`features.brag`). Its bundled music is CC BY 4.0 by [Sascha Ende](https://ende.app): credit him wherever you publish a video made with it.

Tests: `bun run test`. Licence: [MIT](LICENSE).
