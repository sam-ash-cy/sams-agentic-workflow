---
name: org
description: Use when the user wants to run a team of agents with saw (roles, teams, processes), asks about SAW_ROLE, or runs saw role, saw team, saw process or saw org lint. Not needed for single-agent work.
---

# saw org module

The org is opt-in (ADR 0005). saw core runs without it; this skill covers turning it on and using it.

## Check it's on
Run `saw config get org.enabled`. If `false`, ask the user before running `saw org enable` (project layer; `--scope global` or `--scope local` for another layer). `saw org disable` turns it off and keeps the other `org.*` settings.

## Files
- Roles: `roles/<id>.md`, YAML frontmatter (also a Claude Code agent file). Scopes, nearest first: project, business, `~/.saw/roles/`, built-in.
- Teams: `teams/<id>.toml` (members, lead, process). Processes: `processes/<id>.toml` (stages, gates, transitions).
- Built-in: the `solo` role and the `sdlc-v1` process.

## Commands
- `saw role list | show <id> | new <id>`, `saw team list | show <id>`, `saw process show <id>`.
- `saw org lint` after any change to a role, team or process file. Fix every problem it lists.

## Identity
`SAW_ROLE=<id>` applies that role's grants in the guard. A role can only tighten the layer settings, never loosen them. An unknown or unreadable role denies file changes. With the org off, a set `SAW_ROLE` denies file changes too.
