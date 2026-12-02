# Glossary

The words saw uses, in plain terms. Each links to where it's covered in full.

| Word | What it means |
|---|---|
| **saw** | The command-line half of sams-agentic-workflow. It holds settings, runs checks and records results. The plugin's hooks call it. |
| **plugin** | The Claude Code half: skills, review agents and hooks. Without `saw` on your PATH, the hooks have nothing to call. |
| **task** | One piece of work the agent is doing, opened with `saw task start` (or automatically from your prompt). It has a tier, a playbook, required checks and a result. |
| **tier** | How risky a task is: `trivial`, `standard`, `complex` or `critical`. The tier decides which checks are required. [Tiers](COMMANDS.md#tasks-and-verification) |
| **playbook** | What kind of work a task is (`feature`, `debug`, `design`, `spike`, ...). It decides the task's steps. |
| **router** | The skill that picks a task's tier and playbook and says them in one line. Override it with `tier=critical` or `playbook=spike` in your message. |
| **check** | Something that must pass before a task is done. *Mechanical* checks run a command (`test`, `lint`, `typecheck`). *Judgement* checks are reviews (`code_review`, `security_review`, `docs`). |
| **gate** | The Stop hook that holds "done" until the required checks pass. |
| **Verified** | Every required check passed. The other results are Partially verified, Not verified and Blocked. |
| **guard** | The hook that checks every command and edit before it runs: force pushes, deletes, secrets, branch names, and anything your settings deny. A denial is final. |
| **signed review** | A review verdict from a reviewer subagent, signed with your machine's key when it finishes. Under `automation = "auto"`, only signed reviews pass a review check. |
| **waive** | `saw task waive <check> --reason "<why>"`: you skip a check on the open task. Owner only: run it in your own terminal, not through the agent. |
| **automation** | One setting that sets how strict everything is. `auto` (the v2 default) makes every rule block; `assisted` keeps the 1.x soft defaults; `manual` also stops tasks opening from your prompt. [Automation](FEATURES.md#automation-v2-defaults) |
| **hard / soft** | How a rule acts. `hard` blocks; `soft` warns and lets the agent carry on. |
| **layer** | Where a setting lives: global (`~/.saw/config.toml`), project (`workflow.toml`, committed), or local (`workflow.local.toml`, just you). Later layers win, but a committed `workflow.toml` can only tighten guardrails. [Scopes](COMMANDS.md#scopes) |
| **profile** | A ready-made set of settings: `solo`, `team`, `strict`, `autopilot`. `saw profile apply <name>`. [Profiles](COMMANDS.md#profiles) |
| **Trail** | A required tool that maps your code so the agent looks things up instead of reading whole files. `saw init` builds its index and `saw doctor --fix` repairs it. [Trail](../README.md#trail) |
| **handoff** | A note the agent writes so a fresh session can carry on (`saw resume`). |
| **mod** | An optional add-on plugin, such as `dashboard-pane` or `prompt-band`. [Mods](FEATURES.md#mods) |
| **org module** | An opt-in add-on for running a team of agents (roles, a work board, messages). Off unless you run `saw org enable`. [Org module](FEATURES.md#org-module-opt-in) |
