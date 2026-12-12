<p align="center"><img src="assets/banner.svg" alt="sams-agentic-workflow" width="800"></p>

<p align="center">
  <a href="https://github.com/sam-ash-cy/sams-agentic-workflow/releases"><img src="https://img.shields.io/github/v/release/sam-ash-cy/sams-agentic-workflow?sort=semver" alt="release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-d97757" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/runs%20on-bun-black" alt="runs on bun">
</p>

# sams-agentic-workflow

**Make your coding agent prove it's done.** A Claude Code plugin that sizes every task by risk, won't let the agent say "done" until real checks pass, and blocks risky commands before they run.

> **v2 is strict by default.** Every rule blocks rather than warns. Coming from 1.x, or want the softer behaviour? See [Upgrade from 1.x](docs/how-to/upgrade-v2.md) and [Make it less strict](docs/STARTUP.md#make-it-less-strict).

<p align="center"><img src="assets/demo.svg" alt="saw 2.0: a prompt opens a task, the guard denies a badly named branch, signed reviewer verdicts are recorded, and the gate holds done until the checks pass, then reports Verified" width="800"></p>

## What it does

- **Right effort for the risk.** A typo gets a quick test run. A payment change gets a plan, reviews and a threat model.
- **"Done" means checked.** The agent can't finish until tests, lint and reviews have actually passed.
- **Guardrails that hold.** Force pushes, deletes, deploys, secrets and new dependencies are checked before they run.
- **Cheaper sessions.** Token budgets, quiet output, and reminders to compact or hand off to a fresh session.
- **Gets better over time.** It spots checks that keep failing and suggests fixes.

## Install

You need [bun](https://bun.sh) 1.3+, git, [Claude Code](https://claude.com/claude-code) and [Trail](#trail).

```bash
bun add -g @trailhq/trail-code
```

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

Step by step, with what each step does and how to check it worked: [INSTALL.md](docs/INSTALL.md). Then read [Get started](docs/STARTUP.md) to see what your first task looks like.

**Updating:** [INSTALL.md, Update](docs/INSTALL.md#update). From 1.x: [Upgrade from 1.x to 2.0](docs/how-to/upgrade-v2.md).

## Features

| | |
|---|---|
| **Automation** | `auto` (default): a prompt opens a task and every rule blocks. `assisted` or `manual` for less |
| **Router** | Sorts every task from trivial to critical and gives it the right steps |
| **Gate** | Holds "done" until the required checks pass |
| **Guard** | Checks every command and edit against your safety rules |
| **Signed reviews** | Code, security, architecture and UI reviewer agents; a review check passes only on a signed verdict, at most 2 rounds |
| **Branch names** | Commits and pushes need a `<type>/<description>` branch |
| **Test-first** | Can make the agent write a failing test before the code |
| **Token control** | Budgets per task, cost shown above the prompt, auto-compact |
| **Dashboard pane** | `/dashboard-pane` shows and switches every setting beside the chat |
| **Protected branches** | Nothing lands on `main` or a release branch except through a PR; you can let one change through |

Everything can be switched on or off for all your projects, one project, or just you. Easiest way: `/dashboard-pane`, or ask in plain words ("turn off test-first").

All features and their defaults: [docs/FEATURES.md](docs/FEATURES.md).

## Docs

**Start here**
- [INSTALL.md](docs/INSTALL.md): install and update, step by step
- [Get started](docs/STARTUP.md): your first task, making it less strict, setup without `/workflow-setup`
- [Glossary](docs/GLOSSARY.md): tier, gate, guard and the other words used here

**How-to**
- [Upgrade from 1.x to 2.0](docs/how-to/upgrade-v2.md)
- [Pick a release channel](docs/how-to/release-channels.md)
- [Uninstall](docs/how-to/uninstall.md)

**Reference**
- [FEATURES.md](docs/FEATURES.md): every feature, its default and how to change it
- [COMMANDS.md](docs/COMMANDS.md): every command, recipes and profiles
- [CONFIG.md](docs/CONFIG.md): every setting and its default
- [CHANGELOG.md](CHANGELOG.md)

## Trail

[Trail](https://www.npmjs.com/package/@trailhq/trail-code) is required. It builds a map of your code, so the agent looks things up instead of reading whole files.

- `saw init` builds the index; `task start` and each commit rebuild it when it is stale.
- At session start, saw asks once if Trail is missing, unindexed or stale. `saw doctor` checks it and `saw doctor --fix` repairs it.
- Under `automation = "auto"`, `features.trail` is on whenever `trail` is on PATH, and the agent must use Trail before raw `grep` or `cat` on source.

To set up a repo by hand: `trail init --agents claude`.

## Credits

Third-party skills are pinned in `deps.lock.toml` and keep their own licences:
- [mattpocock/skills](https://github.com/mattpocock/skills) (MIT), installed as a companion plugin
- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0), optional UI polish
- [brag](https://github.com/latent-spaces/brag) by Shunit Haviv Hakimi (MIT), optional launch videos. Its music is CC BY 4.0 by [Sascha Ende](https://ende.app): credit him wherever you publish a video made with it.

Licence: [MIT](LICENSE).
