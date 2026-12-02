# Uninstall

## From a project

Removes only the template files you haven't edited:

```bash
saw uninstall --dry-run
saw uninstall
```

`workflow.local.toml`, `.saw/`, the `.gitignore` lines, agent adapters and `core.hooksPath` stay. Remove them by hand if you want (`git config --unset core.hooksPath`).

## From this machine

```bash
claude plugin uninstall sams-agentic-workflow@sams-agentic-workflow
claude plugin prune
claude plugin marketplace remove sams-agentic-workflow
```

Then remove by hand:

1. The `@saw-workflow.md` line in `~/.claude/CLAUDE.md`.
2. `~/.claude/saw-workflow.md` and its `.bak.*` copies.
3. `~/.saw/`, if you don't want to keep your personal settings.
4. The clone (`~/sams-agentic-workflow`) and its PATH entry.

Don't delete `~/.claude/settings.json`: it holds your other Claude Code settings. If the bootstrap created it, compare it with `global/settings.example.json` and remove only what came from there.
