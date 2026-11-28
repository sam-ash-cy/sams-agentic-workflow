# Plan 00 — Automation baseline (2.0.0-beta.1)

**Goal:** saw works on its own in a freshly initialised repo. A prompt opens a task. Reviews run as signed subagents. Branches follow the convention. Work is committed and pushed to the feature branch. A person is asked only before a PR.
**Depends on:** nothing. Lands before plan 01. **Tier:** critical (touches guard, autonomy and verify).
**Evidence:** [AUDIT-v1.0.4.md](AUDIT-v1.0.4.md).

## Design

### Automation level
- New key `automation = "auto" | "assisted" | "manual"`, default `auto`. It sits beside `enforcement`; `enforcement` stays as an alias for the modes.
- `auto` sets `routing.auto = "open"`, every `*.mode = "hard"`, `verify.require_review_evidence = "on"`, `features.parallel_sessions = true`, and `features.trail = true` when `trail` is on PATH.
- `assisted` keeps v1's soft defaults. `manual` turns the automation off.
- A committed layer can still only tighten guardrails.

### Task opens from the prompt
- UserPromptSubmit runs the deterministic rule classifier it already prints and opens a task with that tier and playbook. It skips questions and messages without code.
- `saw task reclassify --tier --playbook` is allowed once per task.
- `routing-guard` also denies write-shaped Bash (`>`, `tee`, `sed -i`, `mv`, `rm`, `git apply`) when no task is open.

### Reviews are signed by subagents
- **Reviewers** (plus `port-reviewer` when the spec names a source repo):
  - `code-reviewer` and `security-reviewer`: always.
  - `scope-reviewer` (new): checks the diff against the spec's scope.
  - `data-reviewer` (new): runs when migrations, data access or auth paths change.
- **Reviewer count by diff size:** ≤10 lines, code plus security; ≤100 lines, add scope; more, the full set. `auth`, `crypto`, `secrets` and CI paths always get the full set.
- **Security checklist:** OWASP Top 10:2025, plus ASI01–05 when prompts, tools or agents change. Built from the MIT-licensed Cloudflare security-audit skill; pin a commit and check its licence first.
- **Reviewer output:** a final JSON verdict `{verdict, findings:[{severity, confidence, file, line, evidence}]}`. Findings below 80 confidence are dropped, and each reviewer follows "what not to flag" rules. Reviewers must run the relevant tests.
- **Signing:** SubagentStop (in `hooks/hooks.json`) matches `agent_type`, parses `last_assistant_message`, keeps `agent_transcript_path`, and writes a signed record. `saw task record code_review|security_review` from the main session is rejected under `auto`.
- **Read-only reviewers:** tools are Read, Grep, Glob plus `Bash(bun run test*)`-style test runners. A PreToolUse rule denies write-shaped Bash for reviewer `agent_type`s.

### Gate
- The Stop gate blocks while the work tree changed and checks are missing. Its block reason names the reviewers to call. `saw sync` sets `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`.
- The real backstop is guard: `git commit` and `git push` are denied until `saw task status` is Verified. The `saw task end` escape is hidden under `auto`.

### Branches
- One module, `cli/src/branch.ts`. Remove the copy in `split.ts`.
- `branch.types` defaults to `feat fix hotfix plan docs refactor test chore ci perf build revert release`. Names follow Conventional Branch v1.1: lowercase, digits, hyphens and dots.
- Guard denies `git switch -c`, `checkout -b`, `branch <new>` and `push` to a non-matching name. Autopilot (until plan 03 replaces it) uses `<type>/<slug>`.
- `branch.base = "auto"`: try `gh repo view --json defaultBranchRef`, then `git symbolic-ref refs/remotes/origin/HEAD`, then `main`, then `master`. `repo.protect.branch` reads from it.
- Always fetch, then branch from `origin/<base>`.

### Commit and push
- `auto` sets `autonomy.actions.commit = allow` and `push = allow`, but only to a convention-named branch that isn't the base, and never force.
- `open_pr = ask`. Merge, deploy and publish stay `never`.
- `saw sync` writes the matching Claude Code allow and deny rules. Deny rules beat every permission mode.

### Hygiene and guard
- `ensureGitignore()` runs on `init`, `doctor --fix` and `task start`. It adds `.saw/`, `workflow.local.toml`, `.claude/settings.local.json`, `graft/` and `.trail/cache/`.
- Commit `workflow.toml`, `docs/`, `.trail/learnings/` and `.github/`.
- `doctor` offers `git rm -r --cached .saw` and asks first.
- `reviewKeyAccess` checks only path-bearing fields (`file_path`, `path`, glob `pattern`, command tokens), not prompts, descriptions or messages.

### Context
- A PreCompact hook prints what the summary must keep: the task, the step, the open review findings.
- SessionStart with `source:"compact"` puts the task state back.
- No handoff prompt under `auto`.

### Feature cleanup
Carry out the owner's decisions in the audit's Bloat section:
- Move the mods out: obsidian, brag, unslop, about_me, advisor.
- Merge `recommend`, `insights` and `context`.
- Fold `task_skills`, `docs_step` and `grilling` into the pipeline stages.
- Deprecate `split`, `review_session` and the `implementer` agent (removed in plan 03).
- `saw migrate` rewrites old keys and warns once. Check `saw adoption --features` first.

## Touch points (verify with graft before editing)
`cli/src/defaults.ts`, `config.ts`, `context.ts`, `routing-guard.ts`, `task.ts` (gate, record), `subagent.ts`, `guard.ts` (`reviewKeyAccess`, branch and push rules), `branch.ts`, `split.ts`, `autopilot.ts`, `init.ts`, `sync` (allow and deny rules), `hooks/hooks.json`, `agents/*.md`, `skills/router/SKILL.md`, and the schema tests.

## Steps (each one: failing test → pass → `saw run test`)
1. `automation` key, its defaults, schema and docs row.
2. Guard false positive in `reviewKeyAccess`.
3. Branch module: types, regex, base detection, guard rules.
4. `ensureGitignore` plus the doctor repair.
5. Task opens from the prompt; write-shaped Bash covered.
6. SubagentStop signed reviews, reviewer selection, read-only reviewer rule.
7. Gate on commit and push; Stop block-cap setting.
8. Commit and push autonomy plus the synced permission rules.
9. PreCompact and SessionStart task state.
10. Feature cleanup and migration.

## Acceptance criteria
- On a fresh `saw init` repo, the first code prompt opens a task with no command typed.
- `git switch -c claude/x` is denied; `feat/x` is allowed.
- `git commit` is denied until a code-reviewer and a security-reviewer subagent have signed records; `saw task record code_review pass` from the main session doesn't count.
- After the reviews pass, the commit and the push to `feat/x` happen without a prompt, and `gh pr create` asks.
- `git status` never lists `.saw/`.
- A subagent prompt that mentions the review key path is not denied.
- With `automation = "assisted"`, the v1 test suite and evals are unchanged.

## Pause conditions
- The Cloudflare skill's licence or terms don't allow vendoring.
- Making push the default conflicts with a committed `safety.push`; ask the owner which wins.
