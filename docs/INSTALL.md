# Install and update

Three steps to install, two to update. For every option and the details behind each step, see [STARTUP.md](STARTUP.md).

## Before you start

You need:
- [bun](https://bun.sh) 1.3 or newer
- [git](https://git-scm.com)
- [Claude Code](https://claude.com/claude-code)

Nice to have: [`gh`](https://cli.github.com) (pull requests), [gitleaks](https://github.com/gitleaks/gitleaks) (secret scan before commits), [Trail](../README.md#trail-recommended) (cheaper code lookups).

## Install

### 1. Download it and add `saw` to your PATH

The plugin's hooks call the `saw` command, so it has to be on your PATH.

**Windows (PowerShell)**

```powershell
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git "$HOME\sams-agentic-workflow"
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$HOME\sams-agentic-workflow\bin", "User")
```

Close the terminal and open a new one.

**macOS / Linux**

```bash
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git ~/sams-agentic-workflow
echo 'export PATH="$HOME/sams-agentic-workflow/bin:$PATH"' >> ~/.zshrc   # or ~/.bashrc
```

Open a new terminal.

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

This installs the Claude Code plugin and the workflow rules. It backs up anything it changes.

### 3. Set up in Claude Code

Open Claude Code in your project and run:

```text
/workflow-setup
```

It checks the install, asks a few questions and sets up the project. If the project already has code, it fills in the docs from it.

**Check it worked:** `saw doctor` ends with `saw doctor: ok`.

## Update

### 1. Get the new version

**Windows**

```powershell
cd "$HOME\sams-agentic-workflow"
git pull
claude plugin marketplace update sams-agentic-workflow
.\bootstrap.ps1
```

**macOS / Linux**

```bash
cd ~/sams-agentic-workflow
git pull
claude plugin marketplace update sams-agentic-workflow
sh bootstrap.sh
```

### 2. Update each project

In each project folder:

```bash
saw init --upgrade --dry-run
saw init --upgrade
```

The dry run shows what will change first. Files you edited yourself are kept and listed, so you can merge them by hand.

## Something wrong?

- `saw: command not found`: open a new terminal; if it still fails, the PATH step didn't stick.
- `skip: plugin install (claude not on PATH)`: make `claude --version` work in that terminal, then run the installer again.
- Anything else: run `saw doctor`; it says what's missing and how to fix it.

To remove it, see [Uninstalling](STARTUP.md#uninstalling).
