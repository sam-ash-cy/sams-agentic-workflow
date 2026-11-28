# Audit of saw v1.0.4 (input to the v2 automation overhaul)

Date: 2026-11-28. Method: grep and file reads of the `release/v1.0.4` checkout. Graft was not on PATH. `origin/main` was checked where noted. Research sources are listed at the end.

**Overall: 3/10.** The foundation is strong: layered config, a generated schema, a guard and tests. But almost every behaviour that matters is advisory, and the defaults leave the hard parts off.

## Scores

| Area | /10 | Evidence |
|---|---|---|
| Config layering and schema | 7 | Clean layers (`cli/src/config.ts:26-32`); committed keys only tighten (`:100-126`); the schema is generated from `cli/src/defaults.ts`. There is no org layer and no per-feature layer |
| Defaults and setup cost | 3 | `routing`, `verify`, `sessions`, `tokens` and `style` modes all default to `soft`. `implementer`, `parallel_sessions`, `trail`, `autopilot` and `review_session` are off. `enforcement = "custom"` |
| Task classification | 3 | `routerNudge` (`context.ts:20-42`) only prints. `routing.auto = "suggest"`. Hard mode (`routing-guard.ts:15-28`) blocks only Edit/Write, not shell writes |
| Review agents | 2 | No hook or command spawns the six `agents/*.md`. A review passes on a self-recorded `saw task record`, because `verify.require_review_evidence = "off"` |
| Verification gate | 3 | The Stop gate blocks once, then lets the stop through when `stop_hook_active` is set (`task.ts:703`). Its message also offers `saw task end` as an escape |
| Orchestration | 4 | `saw split` only prints `cd … && claude` lines. Autopilot runs serial `claude -p` and is off by default. On `origin/main` it has queue dependencies, stacked branches and tier auto-approval (`autopilot.ts:19,39,101,149`), and `cli/src/plan.ts` exists. Reuse these |
| Session handoff | 2 | A handoff is only suggested. `spawn_sessions = "ask"`. `parallel_sessions` is off, so `claude -p` is denied (`guard.ts:152`). The desktop app's "new session" card comes from the app, not saw |
| Branching | 4 | `GOOD_BRANCH` (`branch.ts:12`) is duplicated in `split.ts:12` and no hook enforces it. Autopilot uses `autopilot/<slug>`. There are no `hotfix` or `plan` types. The base is hardcoded to `main`, and two keys (`branch.base` and `repo.protect.branch`) can disagree |
| Git hygiene | 5 | `init` ignores `.saw/` and `workflow.local.toml` (`init.ts:39`), but only once. It misses `.claude/settings.local.json`, `graft/` and `.trail/cache/`, and existing repos are never repaired |
| CI | 3 | One generic `templates/project/.github/workflows/saw.yml`. Nothing is derived from the project's stack or architecture |
| Project management | 0 | No GitHub Issues, Projects or Linear integration |
| Guard correctness | 4 | `reviewKeyAccess` (`guard.ts:224-229`) matches any text in `tool_input`, so a subagent prompt that names the key path is denied. This audit hit it twice |
| Commit and push | 2 | Commit asks. Push is `never` in both `safety.push` and `autonomy.actions.push` |

## Bloat

The owner reviewed this list on 2026-11-28; plan 00 carries it out.

- **Move to opt-in mods:** obsidian, brag, unslop, about_me, advisor.
- **Merge:**
  - `recommend` + `skill_finder` → `recommend`.
  - `retro` + `metrics` + `audit` → `insights`.
  - `style_hook` + `compact_nudge` + `budgets` → `context`.
  - `task_skills`, `docs_step` and `grilling` become pipeline stages, not toggles.
- **Remove, with migration:**
  - `saw split` → `saw org run`.
  - `autopilot` → `saw org run`, reusing its queue, dependency and stacking code.
  - `review_session` → in-session reviewer subagents.
  - The `implementer` agent → implementer sessions.
- **Dashboard:** the pane becomes core; the browser view is opt-in and uses the same API.

## Claude Code limits that shape the design (code.claude.com docs, read 2026-11-28)

| Limit | Consequence |
|---|---|
| Claude Code overrides the Stop hook after 8 consecutive blocks; `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` raises the cap | Gate the commit and the push in guard as well, not only the stop |
| No hook can spawn a subagent | The block reason names the reviewers to call; guard denies commit until their signed records exist |
| SubagentStop provides `agent_type`, `last_assistant_message` and `agent_transcript_path` | Write the signed review record there |
| Plugin agent frontmatter ignores `hooks` and `permissionMode` | Ship the reviewer hooks in `hooks/hooks.json` |
| A reviewer with `Bash` in `tools` can still write files | Add a PreToolUse deny scoped by `agent_type` |
| From v2.1.302, `-p` runs default to denying anything that needs approval | Implementer runs pass `--permission-mode auto --allowedTools … --permission-prompts none --max-turns --max-budget-usd`, and never `--bare` |
| A plugin can't start desktop sessions without a click | One "Start" per batch in the desktop app; headless `claude -p -w` or `claude --cloud` everywhere else |
| Auto-compact continues without confirmation | Use PreCompact plus SessionStart `source:"compact"` to keep the task state |

## Sources

- Claude Code hooks, subagents, headless and permission modes: https://code.claude.com/docs/en/hooks, /sub-agents, /headless, /permission-modes
- Anthropic harness design: https://www.anthropic.com/engineering/harness-design-long-running-apps and /effective-harnesses-for-long-running-agents
- Official code-review and feature-dev plugins: https://github.com/anthropics/claude-plugins-official
- Superpowers: https://github.com/obra/superpowers · Spec Kit: https://github.github.com/spec-kit/ · Kiro specs: https://kiro.dev/docs/specs/
- Cloudflare AI code review: https://blog.cloudflare.com/ai-code-review · Cloudflare vulnerability harness: https://blog.cloudflare.com/build-your-own-vulnerability-harness
- OWASP Top 10:2025: https://top10.owasp.org/ · OWASP Agentic Top 10 2026: https://genai.owasp.org/
- Conventional Branch: https://conventionalbranch.org/ · MADR 4: https://adr.github.io/madr/
- GitHub rulesets: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets · `gh` sub-issues: https://github.blog/changelog/2026-06-10-manage-sub-issues-types-and-dependencies-from-github-cli/
- Linear and GitHub: https://linear.app/docs/github
