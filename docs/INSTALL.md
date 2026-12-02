# Install and update

Install takes three steps. When it's done, go to [Get started](STARTUP.md) for your first task.

## Before you start

You need:
- [bun](https://bun.sh) 1.3 or newer (`bun --version`)
- [git](https://git-scm.com) (`git --version`)
- [Claude Code](https://claude.com/claude-code) (`claude --version`)
- [Trail](../README.md#trail) (`trail --version`): `bun add -g @trailhq/trail-code`. `saw init` builds the index; `saw doctor --fix` repairs it

Nice to have:
- [`gh`](https://cli.github.com) 2.94+, for pull requests
- [gitleaks](https://github.com/gitleaks/gitleaks), for a secret scan before each commit (skipped with a note if missing)

## Install

### 1. Clone it and put `saw` on your PATH

Clone somewhere permanent: the plugin and `saw` run from this folder, and the plugin's hooks call `saw`.

**Windows (PowerShell)**

```powershell
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git "$HOME\sams-agentic-workflow"
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$HOME\sams-agentic-workflow\bin", "User")
```

**macOS / Linux**

```bash
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git ~/sams-agentic-workflow
echo 'export PATH="$HOME/sams-agentic-workflow/bin:$PATH"' >> ~/.zshrc   # or ~/.bashrc
```

Open a new terminal, then check: `saw doctor --no-plugin` should print `ok` lines.

### 2. Run the installer

**Windows**

```powershell
cd "$HOME\sams-agentic-workflow"
.\bootstrap.ps1
```

**macOS / Linux**

```bash
sh ~/sams-agentic-workflow/bootstrap.sh
```

To see what it would change first, add `-DryRun` (Windows) or `--dry-run`.

It installs, in `~/.claude`:
- the Claude Code plugin, plus its two companions (`mattpocock-skills`, `engineering`) and the `dashboard-pane` mod
- the workflow rules: `saw-workflow.md`, imported from your `CLAUDE.md`
- `settings.json`, only if you have none

It backs up anything it changes (`*.bak.<timestamp>`) and never overwrites your existing `settings.json`.

### 3. Set up your project

Open Claude Code in your project and run:

```text
/workflow-setup
```

It checks the install, asks a few questions and adds `workflow.toml`, `AGENTS.md` and a `docs/` folder to the project. If the project already has code, it fills the docs in from it.

**Done when** `saw doctor` ends with `saw doctor: ok`. Next: [Get started](STARTUP.md).

## Update

Coming from 1.x? Follow [Upgrade from 1.x to 2.0](how-to/upgrade-v2.md) instead: 2.0 changes defaults.

### 1. Update the clone and the plugin

**Windows**

```powershell
cd "$HOME\sams-agentic-workflow"
git pull
claude plugin marketplace update sams-agentic-workflow
claude plugin update sams-agentic-workflow@sams-agentic-workflow
.\bootstrap.ps1
```

**macOS / Linux**

```bash
cd ~/sams-agentic-workflow
git pull
claude plugin marketplace update sams-agentic-workflow
claude plugin update sams-agentic-workflow@sams-agentic-workflow
sh bootstrap.sh
```

**Restart Claude Code.** The installed plugin is a snapshot and only reloads on restart; `saw doctor` warns until it does.

### 2. Update each project

In each project folder:

```bash
saw init --upgrade --dry-run
saw init --upgrade
saw migrate --dry-run
saw migrate
saw sync
```

- `saw init --upgrade` updates template files you haven't edited, and lists the ones you have as `kept (edited)` so you can merge them by hand.
- `saw migrate` rewrites settings that were renamed or merged, and names deprecated ones for you to remove.
- `saw sync` writes the resolved settings and agent models.

Run each with `--dry-run` first to see what will change.

## Other ways to install

**Plugin for one repo only.** Teammates get it from the committed `.claude/settings.json`. Use the URL, not a local path:

```bash
claude plugin marketplace add https://github.com/sam-ash-cy/sams-agentic-workflow.git --scope project
claude plugin install sams-agentic-workflow@sams-agentic-workflow --scope project
claude plugin install mattpocock-skills@sams-agentic-workflow --scope project
claude plugin install engineering@sams-agentic-workflow --scope project
```

Each developer still needs step 1 (`saw` on their PATH) for the hooks to run.

**`saw` only, no plugin.** Do step 1, then `saw init` in the project. You get settings and `saw run`, but no hook runs, so nothing is guarded or gated.

**A different channel** (beta, or a pinned version): [Pick a release channel](how-to/release-channels.md).

## Something wrong?

| You see | Do this |
|---|---|
| `saw: command not found` | Open a new terminal. If it still fails, the PATH step didn't stick: run step 1 again. |
| `permission denied` running `saw` | Your clone predates the exec-bit fix: `git pull`, or `chmod +x ~/sams-agentic-workflow/bin/saw`. |
| `skip: plugin install (claude not on PATH)` | Make `claude --version` work in that terminal, then run the installer again. Finished steps are skipped. |
| `saw doctor` warns the plugin snapshot is stale | Run `claude plugin update sams-agentic-workflow@sams-agentic-workflow`, then restart Claude Code. |
| Anything else | `saw doctor` names what's missing and how to fix it. `saw doctor --fix` repairs `.gitignore` and forgets deleted projects. |

To remove it: [Uninstall](how-to/uninstall.md).
