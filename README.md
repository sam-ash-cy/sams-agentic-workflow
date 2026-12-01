<p align="center"><img src="assets/banner.svg" alt="sams-agentic-workflow" width="800"></p>

<p align="center">
  <a href="https://github.com/sam-ash-cy/sams-agentic-workflow/releases"><img src="https://img.shields.io/github/v/release/sam-ash-cy/sams-agentic-workflow?sort=semver" alt="release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-d97757" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/runs%20on-bun-black" alt="runs on bun">
</p>

# sams-agentic-workflow

**Make your coding agent prove it's done.** A Claude Code plugin that sizes every task by risk, won't let the agent say "done" until real checks pass, and blocks risky commands before they run.

> **Early development.** A big overhaul (v2) is under way, so expect rough edges.

<p align="center"><img src="assets/demo.svg" alt="A task routed as standard, a force push blocked by the guard, then the gate holding 'done' until the test and code review pass" width="800"></p>

## What it does

- **Right effort for the risk.** A typo gets a quick test run. A payment change gets a plan, reviews and a threat model.
- **"Done" means checked.** The agent can't finish until tests, lint and reviews have actually passed.
- **Guardrails that hold.** Force pushes, deletes, deploys, secrets and new dependencies are checked before they run.
- **Cheaper sessions.** Token budgets, quiet output, and reminders to compact or hand off to a fresh session.
- **Gets better over time.** It spots checks that keep failing and suggests fixes.

## Install

You need [bun](https://bun.sh) 1.3+, git and [Claude Code](https://claude.com/claude-code).

**Windows (PowerShell)**

```powershell
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git "$HOME\sams-agentic-workflow"
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$HOME\sams-agentic-workflow\bin", "User")
# open a new terminal, then:
cd "$HOME\sams-agentic-workflow"; .\bootstrap.ps1
```

**macOS / Linux**

```bash
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git ~/sams-agentic-workflow
echo 'export PATH="$HOME/sams-agentic-workflow/bin:$PATH"' >> ~/.zshrc   # or ~/.bashrc
# open a new terminal, then:
sh ~/sams-agentic-workflow/bootstrap.sh
```

Then, in Claude Code, run **`/workflow-setup`**. It checks everything and sets up your project.

Step-by-step guide: [docs/INSTALL.md](docs/INSTALL.md).

## Update

```bash
cd ~/sams-agentic-workflow
git pull
claude plugin marketplace update sams-agentic-workflow
sh bootstrap.sh                 # Windows: .\bootstrap.ps1
saw init --upgrade              # in each project
```

Coming from 1.x: [docs/how-to/upgrade-v2.md](docs/how-to/upgrade-v2.md).

## Features

| | |
|---|---|
| **Router** | Sorts every task from trivial to critical and gives it the right steps |
| **Gate** | Holds "done" until the required checks pass |
| **Guard** | Checks every command and edit against your safety rules |
| **Reviews** | Code, security, architecture and UI review agents |
| **Test-first** | Can make the agent write a failing test before the code |
| **Token control** | Budgets per task, cost shown above the prompt, auto-compact |
| **Dashboard pane** | `/dashboard-pane` shows and switches every setting beside the chat |
| **Planner + autopilot** | Turns a goal into a plan, then works through it one PR at a time |

Everything can be switched on or off for all your projects, one project, or just you. Easiest way: `/dashboard-pane`, or ask in plain words ("turn off test-first").

All features and their defaults: [docs/FEATURES.md](docs/FEATURES.md).

## Docs

- [INSTALL.md](docs/INSTALL.md): install and update, step by step
- [FEATURES.md](docs/FEATURES.md): every feature, its default and how to change it
- [COMMANDS.md](docs/COMMANDS.md): every command and setting
- [STARTUP.md](docs/STARTUP.md): the full setup guide, release channels and uninstalling
- [CHANGELOG.md](CHANGELOG.md)

## Trail (recommended)

[Trail](https://www.npmjs.com/package/@trailhq/trail-code) builds a map of your code, so the agent looks things up instead of reading whole files. That saves a lot of tokens on bigger repos.

```bash
bun add -g @trailhq/trail-code
trail init --agents claude              # in each repo
saw config set features.trail true --scope local
```

## Credits

Third-party skills are pinned in `deps.lock.toml` and keep their own licences:
- [mattpocock/skills](https://github.com/mattpocock/skills) (MIT), installed as a companion plugin
- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0), optional UI polish
- [brag](https://github.com/latent-spaces/brag) by Shunit Haviv Hakimi (MIT), optional launch videos. Its music is CC BY 4.0 by [Sascha Ende](https://ende.app): credit him wherever you publish a video made with it.

Licence: [MIT](LICENSE).
