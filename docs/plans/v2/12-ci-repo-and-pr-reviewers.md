# Plan 12 — CI from the architecture, repo setup, optional PR reviewers

**Goal:**
- A project's CI is generated from what its ADRs and specs chose (language, framework, data store, UI, deploy target) and kept in step when they change.
- A project with no GitHub repo is offered one, and it is set up end to end.
- Free external PR reviewers can be added as an optional step.

**Depends on:** 00 (profile, branches, gate). Lands with or after 04, because it uses the planner and ADR output. **Tier:** complex. It changes CI and is outward-facing.

## Design

### CI from the architecture (`saw ci plan | apply | check`)
- **Inputs:** stack facts. `saw ci plan` reads the project's ADRs (MADR front matter `stack:` block, written by the architecture interview and the planner), then confirms or fills gaps from the manifests (`package.json`, `bun.lock`, `pyproject.toml`, `composer.json`, `go.mod`, `Cargo.toml`, `Dockerfile`, `wrangler.toml`, etc.).
- **Output:** `.github/workflows/saw-ci.yml`, built from composable job templates in `templates/ci/`. Every action is pinned to a commit SHA, as the current `saw.yml` already does.

| Job | When |
|---|---|
| lint, format check, typecheck, unit tests | always, per detected language |
| build | a build script or Dockerfile exists |
| integration tests with service containers | an ADR names a database or queue (Postgres, MySQL, Redis…) |
| e2e (Playwright) | the project has a UI |
| dependency audit (`osv-scanner`, or the ecosystem's own audit) | always |
| secret scan (`gitleaks`) | always |
| SAST (CodeQL, free for public repos; Semgrep CE otherwise) | always |
| migration check | migrations exist |
| preview deploy | an ADR names a deploy target and the owner opts in |

- **Keeping it current:** when an ADR or spec changes the stack, the planner sets `ci_drift`. `saw ci check`, run in the gate and in CI, fails until `saw ci apply` regenerates the workflow.
- **Hand edits:** `saw ci apply` shows a diff and asks before overwriting a hand-edited workflow. Hand-written jobs go in `saw-ci.local.yml` and are merged in.
- **Gate:** a unit is Verified only when the same commands pass locally (`saw run ci`). Pushed branches then run the workflow. The orchestrator reads the result with `gh run watch` before it asks to open a PR. After 3 failed fix attempts it stops, and weakening tests is banned (no skips, no raised timeouts, no `any`, no inline lint disables).
- **Settings:** `ci.provider = "github"` (default) or `"none"`; `ci.jobs.*` toggles each job; `ci.required` lists the checks that become required status checks.

### No GitHub repo? Offer to create one
- **Trigger:** `saw init`, `saw setup` and task start find no `origin`, or an `origin` that isn't on GitHub. They ask once: "No GitHub repo. Create one?" with three choices: private (default), public, or skip.
- **On yes:** `gh repo create <owner>/<name> --private --source . --push`. Reuse `initRepoPlan` (`cli/src/main.ts:184`) and `saw repo`. Then:
  1. Set the default branch, and set `branch.base = "auto"`.
  2. Add a ruleset on the base branch: PR required, required status checks from `ci.required`, no force-push or deletion, and "require approval of most recent push" so an agent's PR needs a person. Push rulesets are private/internal only, so branch-name rules are enforced by saw's guard otherwise.
  3. `saw ci apply`, then commit and push it on `ci/initial-setup`.
  4. Turn on Dependabot alerts and security updates, and secret scanning plus push protection where available.
  5. Create a GitHub Project and the issue types (Epic, Feature, Task, Bug) when `pm.backend = "github"`.
  6. Add the labels the PM adapter uses.
- `gh` missing or not authenticated: print the one command to run (`gh auth login`) and continue offline. Never ask for a token.
- Every step is shown in a single list first and runs on one yes. Repo creation and visibility are outward actions, so they always ask, even under `auto`.

### Optional external PR reviewers (`saw reviewers add <name>`)
These are off by default, offered once after repo setup, and add to saw's in-session reviewers rather than replacing them. Pricing changes often, so check each vendor's current terms when implementing.

| Reviewer | Cost (verify) | How it is added |
|---|---|---|
| CodeRabbit | Free for public repos; free tier gives PR summaries on private repos | GitHub App, plus a `.coderabbit.yaml` from a template |
| Qodo Merge / PR-Agent (open source) | Free; bring your own model key | GitHub Action `qodo-ai/pr-agent`, key from repo secrets |
| Gemini Code Assist for GitHub | Free consumer tier | GitHub App, plus `.gemini/config.yaml` |
| Sourcery | Free for open source | GitHub App |
| SonarQube Cloud | Free for public projects | GitHub App, plus a workflow step |
| CodeQL | Free for public repos (GitHub Advanced Security for private) | Already in the generated CI |
| GitHub Copilot code review | Needs a Copilot plan | Ruleset "automatic Copilot review" |
| Cursor Bugbot, Claude Code Action | Paid / API key | Documented only, not offered by default |

- Installing an app is the owner's click. saw opens the install page and writes the config file.
- An API-key reviewer goes into repo secrets through `gh secret set`, which the owner runs. saw never handles the key.
- Findings come back into the PR. The orchestrator summarises them before asking to merge.

## Touch points
`templates/project/.github/workflows/saw.yml`, new `templates/ci/`, `cli/src/main.ts` (`initRepoPlan`, `saw repo`), `init.ts`, `defaults.ts` (`ci.*`, `reviewers.*`), the PM adapter from plan 02, the architecture interview skill from plan 04.

## Acceptance criteria
- A Bun + Postgres project whose ADR names Playwright gets a workflow with lint, typecheck, tests, a Postgres service, e2e, osv-scanner, gitleaks and CodeQL, and `actionlint` passes on it.
- Changing the ADR's database fails `saw ci check` until `saw ci apply` is run.
- A folder with no remote is offered one repo; on yes, the repo, ruleset, CI, Project and labels exist after a single approval.
- `saw reviewers add coderabbit` writes the config and prints the install link, and never stores a credential.
