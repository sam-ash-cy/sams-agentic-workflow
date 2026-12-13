// Built-in defaults: the lowest settings layer. Every valid key appears here,
// so `saw doctor` treats any key missing from this tree as unknown.

export type Value = string | number | boolean | Value[] | Table;
export interface Table {
  [key: string]: Value;
}

export const DEFAULTS: Table = {
  // Every toggle changes what the CLI or a hook does (cli/test/settings.test.ts
  // fails on one that doesn't). grilling, tdd and trail shape the steps
  // `saw task start` prints for the agent; code_review and security_review
  // drop those checks from [verify].
  features: {
    grilling: true,
    tdd: true,
    code_review: true,
    security_review: true,
    verify_hook: true,
    budgets: true,
    compact_nudge: true,
    style_hook: true,
    format_hook: true,
    trail: false,
    obsidian: true,
    metrics: true,
    dashboard: true,
    // The github bus transport (plan 02): a mirror of threads as issue comments. Off by default.
    bus_github: false,
    retro: true,
    audit: true,
    // saw task start suggests them; saw guard denies
    // `git worktree add` / `claude -p` when off.
    worktrees: true,
    parallel_sessions: false,
    // Never work on [branch].base: saw task start branches (or opens a
    // worktree) off it, saw guard denies commits there and edits during a
    // non-trivial task.
    branch_guard: true,
    // Third-party UI polish skill (deps.lock.toml): a design-playbook step when
    // on; saw sync denies the skill when off.
    unslop: false,
    // Third-party launch-video skill (deps.lock.toml): an optional step after a
    // feature or foundation PR merges; saw sync denies it when off.
    brag: false,
    // feature and foundation tasks end with a docs step (Diataxis split).
    docs_step: true,
    // saw task end flags docs still blank in a project with code, and command,
    // config or API changes without a docs/reference change; the docs step also
    // covers debug, integration and hardening tasks.
    living_docs: true,
    // Standard-or-higher tasks: the session plans and reviews; the implementer
    // agent (models.roles.implement) writes each planned unit.
    implementer: false,
    // SessionStart adds a summary of the about-me profile (~/.saw/about-me.md,
    // docs/about-me.md, .saw/about-me.local.md) to the session's context.
    about_me: true,
    // UserPromptSubmit suggests missing MCP servers and skills from
    // recommendations.toml when the prompt or project needs them.
    recommend: true,
    // saw task end suggests up to 3 catalog skills that fit the finished task.
    skill_finder: true,
    // Claude Code's built-in advisor (advisorModel, written by saw sync). Off by
    // default (plan 15 Part I); when on, standard-or-higher tasks owe an advisor
    // check before the PR.
    advisor: false,
    // saw task start names the skills that fit the task's playbook ([task_skills]),
    // to run where they help, and how to install the ones missing.
    task_skills: true,
    // Merged groups (plan 00): a group key sets its members in the same layer, unless
    // that layer sets a member itself. insights = retro + metrics + audit;
    // context = style_hook + compact_nudge + budgets; recommend also covers skill_finder.
    insights: true,
    context: true,
  },
  // The task pipeline's optional stages, in place of the grilling, task_skills and
  // docs_step toggles: grill (question the plan), skills (name the playbook's skills), docs.
  pipeline: { stages: ["grill", "skills", "docs"] },
  // features.task_skills: skills per playbook for standard-or-higher tasks;
  // "plan" applies to every complex or critical task. Skills only, never agents; a
  // skill that isn't installed is skipped with a note. Plan 15 Part I: the old
  // documentation, tech-debt and code-review slots wait for saw's own skills
  // (stages 3, 7 and 4); code review falls back to the signed reviewers.
  task_skills: {
    plan: ["mattpocock-skills:grilling", "mattpocock-skills:codebase-design", "mattpocock-skills:domain-modeling"],
    foundation: ["mattpocock-skills:codebase-design", "mattpocock-skills:domain-modeling"],
    design: ["frontend-design:frontend-design", "design:design-critique", "web-design-guidelines"],
    feature: ["mattpocock-skills:tdd"],
    integration: ["api-design-rules", "mattpocock-skills:tdd"],
    debug: ["mattpocock-skills:diagnosing-bugs"],
    spike: ["mattpocock-skills:prototype", "mattpocock-skills:research"],
    hardening: ["appsec-review"],
    audit: ["appsec-review"],
  },
  // features.advisor: the model the advisor tool asks (global or project layer).
  advisor: { model: "claude-opus-5-5" },
  // auto: the agent offers to run `saw recommend add <id>` once the user agrees;
  // manual: it only shows the install command.
  recommend: { mode: "auto", mcp: true, skills: true },
  // Skills that must run before a PR, e.g. ["security-review", "simplify"]. Each
  // becomes a required check (skill:<name>) recorded with saw task record.
  pre_pr: { skills: [], tiers: ["standard", "complex", "critical"] },
  project: { type: "web" },
  autonomy: {
    level: "propose",
    actions: {
      commit: "ask",
      push: "never",
      open_pr: "ask",
      add_dependency: "ask",
      self_improve: "propose",
      edit_global: "never",
      spawn_sessions: "ask",
      // Posting bus records to the github mirror (saw bus sync --post).
      bus_post: "ask",
    },
  },
  // features.branch_guard: the branch to branch off (global or project layer).
  // One switch for the five enforcement modes: strict sets routing, verify, tdd, tokens and style
  // .mode to hard, relaxed sets them to soft, custom (the default) leaves each to its own key.
  // It only fills a mode no layer set.
  // A guardrail: workflow.toml can raise it to strict, only your own layers can relax it.
  enforcement: "custom",
  // How much saw does on its own (config.ts AUTOMATION_PRESET). auto: tasks open from
  // the prompt, verify is hard (the other modes stay soft), context saving is enforced,
  // parallel sessions are allowed and trail is on when it is on PATH. assisted: the v1 defaults. manual: those, and no task opens itself.
  // A key you set beats the preset; a committed workflow.toml can only tighten through it.
  automation: "auto",
  // The org kernel (plan 01): roles/, teams/ and processes/ files, the business layer
  // (~/.saw/businesses/<business>/business.toml, for projects it lists) and identity in
  // guard (SAW_ROLE). Off: saw task works as in v1. Identity applies whenever SAW_ROLE is
  // set, since a role can only narrow what the layers allow.
  // The dispatcher (plan 03): saw org tick runs at most max_concurrent agents at once, saw org
  // run ticks every tick_seconds, and a run that crashes max_retries times escalates. budget_usd
  // caps the business (0: no cap); roles and teams set their own budget_usd in their files.
  org: { enabled: false, business: "", default_team: "", default_process: "sdlc-v1", max_concurrent: 3, tick_seconds: 60, max_retries: 2, budget_usd: 0 },
  // The dev team's process (plan 04): verify and review send work back to build at most
  // max_rework times; then the item waits on you.
  sdlc: { max_rework: 3 },
  // Where a role's agent runs (plan 03): worktree (headless claude in its own git worktree),
  // session (headless claude in this checkout) or subagent (asked of the current session).
  // A role file's runner wins over default; a runner that isn't enabled is never picked.
  runners: { default: "worktree", worktree: { enabled: true }, session: { enabled: true }, subagent: { enabled: true } },
  // The message bus (plan 02): fs keeps .saw/org/ local; git syncs it on the orphan branch
  // (never main, ADR 0003); github mirrors it (features.bus_github). Threads of done items
  // are pruned after retention_days; 0 keeps them forever.
  bus: { transport: "fs", branch: "saw-org", retention_days: 90 },
  // The work board: a claim is a lease that expires after lease_minutes.
  board: { lease_minutes: 30 },
  // mode auto: a worktree for complex and critical tasks (features.worktrees), a branch otherwise.
  // base "auto": detect the repo's default branch (branch.ts detectBase). types: the
  // <type>/ prefixes a branch name may use; enforce_names: saw guard denies creating or
  // pushing a branch whose name doesn't match (automation = auto turns it on).
  branch: {
    base: "main",
    mode: "auto",
    types: ["feat", "fix", "hotfix", "plan", "docs", "refactor", "test", "chore", "ci", "perf", "build", "revert", "release"],
    enforce_names: false,
    // D31: saw task start (and a task opened from the prompt) fetches, then fast-forwards
    // the branch when the tree is clean. Never rebases or resets.
    fast_forward: false,
    // Branches nothing lands on except through a PR: saw guard denies a commit, merge,
    // cherry-pick, rebase or push there. "<default>" is branch.base. saw branch allow lets
    // one through; a committed workflow.toml may only add to the list.
    protected: ["<default>", "release/*"],
  },
  // mode hard (D32): saw guard denies raw grep/rg/cat/sed -n/head/tail on source files
  // until a trail call has run in the task, and every prompt shows the fix while
  // trail isn't on PATH. soft: features.trail only shapes the task steps.
  trail: { mode: "soft" },
  // routing.mode hard (opt-in; features.verify_hook): saw guard denies edits to files in a saw project
  // until a task is open (router skill, then `saw task start` or `saw task adhoc`). soft = nudges only.
  // The tier floor: a task is at least standard past trivial_max_files files or trivial_max_lines changed lines
  // since it started, and critical when a changed path matches a critical_paths glob.
  routing: {
    default_tier: "auto",
    always_grill: ["complex", "critical"],
    mode: "soft",
    // With no task open, the UserPromptSubmit hook classifies the prompt by fixed rules (cli/src/auto-route.ts,
    // no model call). suggest: the router nudge proposes the saw task start line. open: it opens a provisional
    // task the agent confirms with saw task retier or saw task start before verify lets a commit through.
    // start: it opens a full task (saw task reclassify fixes the tier or playbook, once). off: none of these.
    auto: "open",
    trivial_max_files: 3,
    trivial_max_lines: 60,
    critical_paths: ["**/auth/**", "**/*secret*", "**/migrations/**", "infra/**", "**/*.tf", ".github/workflows/**"],
  },
  // features.tdd: mode hard = on standard-or-higher tasks in these playbooks, saw
  // guard denies code edits (tests excepted) until `saw run test` has failed since
  // the task started. Needs [checks].test. soft = the step only.
  tdd: { mode: "soft", playbooks: ["feature", "foundation", "integration", "debug"] },
  tokens: {
    mode: "soft",
    warn_at: 0.8,
    budget: { trivial: 20000, standard: 150000, complex: 600000, critical: 1000000 },
  },
  models: {
    mode: "routed",
    cheap: "haiku",
    mid: "sonnet",
    strong: "opus",
    roles: {
      explore: "cheap",
      research: "cheap",
      implement: "strong",
      architect: "strong",
      review: "mid",
      security_review: "strong",
      ui_verify: "mid",
      // Per-tier pairing (agents.ts phaseSetting): implementer covers implement,
      // reviewer covers review and security_review, second_opinion is an extra
      // reviewer pass. "" falls back to the role above; automation = auto sets them.
      implementer: { trivial: "", standard: "", complex: "", critical: "" },
      reviewer: { trivial: "", standard: "", complex: "", critical: "" },
      second_opinion: { trivial: "", standard: "", complex: "", critical: "" },
    },
  },
  // Cost caps (D21): USD per task by tier and per project per day, and the turn cap
  // passed to headless runs (--max-budget-usd, --max-turns). A cap hit ends the unit
  // as blocked with one question. 0 = no cap; automation = auto sets provisional caps
  // until the pilot run (D29) fixes the defaults.
  budgets: {
    task: { trivial: 0, standard: 0, complex: 0, critical: 0 },
    daily_usd: 0,
    max_turns: 0,
  },
  // Commands for mechanical checks, run by `saw run <name>`. Checks with no
  // command (reviews, threat models) are recorded with `saw task record`.
  checks: {},
  verify: {
    // What `saw task record code_review|security_review pass` needs besides the
    // agent's word: "off" nothing; "agent" a reviewer subagent's report from this
    // task, saved under .saw/reviews/ and passed with --report; "signed" only a
    // reviewer subagent's signed verdict.
    // A guardrail: workflow.toml can raise it, only your own layers can lower it.
    require_review_evidence: "off",
    // mode hard (opt-in; features.verify_hook): saw guard denies git commit, git push and gh pr create
    // while the open task isn't Verified, or its tier is below the diff's floor (routing.trivial_max_*,
    // routing.critical_paths). soft = the Stop gate only. A guardrail: workflow.toml can raise it, only your own layers can lower it.
    mode: "soft",
    // Claude Code's CLAUDE_CODE_STOP_HOOK_BLOCK_CAP, written by saw sync: how many Stop blocks in a
    // row before Claude Code lets the agent stop anyway. 0 = leave Claude Code's default (8).
    // The commit and push guard, not the Stop gate, is what holds unverified work (ADR 0002).
    stop_block_cap: 0,
    // Signed review rounds per reviewer per task before it stops holding the work (0 = no cap).
    max_review_rounds: 0,
    // Required mechanical checks that may have no [checks] command without blocking
    // Verified. Any other required check with no command makes a task "Not verified".
    allow_unconfigured: [],
    // The low-risk lane: a diff whose every path matches paths, and none matches exclude,
    // routing.critical_paths or a sensitive path (auth, crypto, secrets, CI), owes run
    // instead of its tier's checks (no test, no review). Docs-only by default (D39);
    // markdown that changes agent behaviour (skills, agents, hooks, prompts, CLAUDE.md) is
    // excluded. trivial_max_lines > 0 also lets a trivial-tier diff of at most that many
    // lines, with no data path, through. A committed workflow.toml can only narrow it.
    low_risk: {
      paths: ["**/*.md", "**/*.mdx", "**/*.rst", "**/*.adoc", "docs/**/*.{txt,png,jpg,jpeg,gif,webp}"],
      exclude: [
        "**/skills/**", "**/agents/**", "**/.agents/**", "**/hooks/**", "**/prompts/**", "**/playbooks/**", "**/commands/**",
        "**/rules/**", "**/roles/**", "**/.ai/**", "**/global/**", "**/templates/**", "**/mods/**", "**/.github/**", "**/.claude/**", "**/.cursor/**",
        "**/CLAUDE*.md", "**/AGENTS*.md", "**/SKILL.md", "**/GEMINI*.md", "**/*.instructions.md", "**/.gitlab-ci*",
        // Markdown saw reads at runtime: saw profile apply writes its TOML blocks into settings,
        // and the SessionStart hook puts about-me into every session's context.
        "docs/COMMANDS.md", "docs/about-me.md",
      ],
      run: [],
      trivial_max_lines: 0,
    },
    trivial: { run: ["test"] },
    standard: { run: ["format", "lint", "typecheck", "test", "code_review", "security_review", "advisor", "docs"] },
    complex: { extends: "standard", run: [] },
    critical: { extends: "complex", run: ["e2e", "dep_audit", "threat_model", "rollback_plan"] },
  },
  context: {
    agents_md_max_lines: 100,
    claude_md_max_lines: 200,
    // Context-usage nudges (saw context, a UserPromptSubmit hook). Each
    // threshold is a share of window_tokens; each fires once per session.
    window_tokens: 200000,
    suggest_compact_at: [0.5, 0.7],
    handoff_at: 0.85,
    // At this share of the window saw guard holds edits and tool work until /compact,
    // /clear or `saw context continue` (the owner approves it). 0 = off. Lower is stricter.
    force_at: 0,
    // Claude Code's own auto-compact, written by saw sync: "inherit" leaves
    // autoCompactEnabled alone, "on"/"off" set it. autocompact_window (tokens,
    // 100000-1000000) sets autoCompactWindow; 0 leaves it alone. Global layer:
    // saw sync --global writes ~/.claude/settings.json; else .claude/settings.local.json.
    autocompact: "inherit",
    autocompact_window: 0,
  },
  // rewrite_commands: saw guard runs a Bash call that is exactly a [checks]
  // command as `saw run <check>` instead.
  output: { quiet: true, max_lines: 60, full_logs: ".saw/logs", rewrite_commands: false },
  // Reply shape and length. max_words caps prose only (code blocks don't count);
  // by_tier overrides it per tier, 0 = use max_words. saw style-check enforces it.
  style: {
    tone: "normal",
    max_words: 250,
    by_tier: { trivial: 80, standard: 0, complex: 0, critical: 600 },
    mode: "soft",
  },
  // saw plan: one headless session turns a goal into ADR drafts, a roadmap
  // and [proposed] queue items. Never approves, edits code or commits.
  plan: { max_usd: 3, queue: "docs/plans/queue.md" },
  // Plan 15 Part F. review.auto: start the reviews when an implementor reports done.
  // max_turns: Claude Code's turn cap for every saw agent (maxTurns in agents/*.md, kept
  // in step by SessionStart and saw sync). Too low and a reviewer stops before its verdict.
  review: { auto: true, max_turns: 40 },
  // pr.open: ask before opening a PR, or open it on its own (auto); mode: draft or ready;
  // autofix: let Claude Code's Auto-fix push fixes to the PR.
  // required: commits on an unprotected branch with no PR are a capped nudge at Stop.
  // after_merge: a commit or push on a branch whose PR merged or closed asks (or is denied).
  pr: { open: "ask", mode: "draft", autofix: false, required: true, after_merge: "ask" },
  // The orchestrator (stage 2): plan mode first, docs reviewed before code, and a hard
  // batch budget in dollars, even with a soft tokens.mode.
  orchestrator: { require_plan_mode: true, review_docs_first: true, max_usd: 15 },
  // vault_path: the central personal vault (absolute; global or local layer only).
  knowledge: { store: "repo", vault_path: "" },
  // saw sanitize: extra names of yours to flag before going public, besides git
  // user.name/email and the OS user (global or local layer only).
  // flow: "main" releases and tags on main; "release-branch" cuts on
  // release/vX.Y.Z or hotfix/*, and saw release tag tags main after the merge.
  release: { names: [], flow: "main" },
  // Agents this project supports; saw agents check verifies each reads AGENTS.md.
  agents: { enabled: ["claude"] },
  // Workflow event log (.saw/events.jsonl): tier picks, gate blocks/passes,
  // guard denies/rewrites, budget warnings, signed reviews, saw run results.
  // level: "debug" adds chatty events (format-hook runs), "info" is the normal
  // timeline, "warn" keeps only blocks, denies, failures and budget warnings.
  logging: { enabled: true, level: "info" },
  dashboard: {
    panels: ["outcomes", "first_pass_rate", "findings_by_category", "rework", "cost_per_task", "promotion_effect", "adoption", "events"],
    // saw dashboard --serve: port on 127.0.0.1, and how many recent events the timeline shows.
    port: 4173,
    events_limit: 50,
    output: ".saw/dashboard.html",
    // Also write the panels as a Markdown note, e.g. "docs/metrics.md" for the vault. Empty: off.
    obsidian_note: "",
  },
  // Whole-project auditors: skill names run when a task's tier or
  // playbook is in triggers; saw task start lists them with their token budget.
  // Third-party auditors must be pinned in deps.lock.toml first.
  audit: {
    auditors: ["appsec-review", "dependency-audit-rules", "web-quality-audit"],
    triggers: ["critical", "hardening", "audit"],
    token_budget: 100000,
  },
  // GitHub settings as code, for saw repo plan|apply. Off until enabled.
  repo: {
    enabled: false,
    merge: { squash: true, merge_commit: false, rebase: false, delete_branch_on_merge: true, auto_merge: false },
    protect: { branch: "main", require_pr: true, required_approvals: 1, required_checks: [], block_force_push: true },
    security: { secret_scanning: true, push_protection: true, dependabot_alerts: true, dependabot_fixes: true },
    labels: ["tier:trivial", "tier:standard", "tier:complex", "tier:critical"],
  },
  // saw retro: a check failing in this many tasks becomes a proposal.
  retro: { repeat_threshold: 2, proposals_dir: "docs/proposals" },
  // saw eval: before/after comparison of the eval suite (claude plugin eval).
  evals: { baseline: "evals/baseline.json", max_token_increase: 0.1, runs: 3 },
  deps: { lock: "deps.lock.toml", allowed_licences: ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "CC-BY-4.0"] },
  safety: {
    push: "never",
    destructive_approval: true,
    deploy_approval: true,
    no_secrets: true,
    deny: ["rm -rf", "git push --force", "git push -f", "curl | sh"],
    // A recursive delete (rm -rf, Remove-Item -Recurse, rd /s) is judged by its target
    // (rm-guard.ts): target, ask (every one asks) or deny (every one is denied).
    rm_rf: "target",
    // Hardcoded secrets in edits are denied, and secrets in MCP tool output become
    // placeholders the guard swaps back in (redact.ts).
    redact: true,
  },
};

// Allowed values for enum keys; checked by `saw doctor` and `saw config set`.
export const ENUMS: Record<string, string[]> = {
  enforcement: ["custom", "strict", "relaxed"],
  automation: ["auto", "assisted", "manual"],
  "recommend.mode": ["auto", "manual"],
  "project.type": ["web", "api", "cli", "lib", "infra"],
  "autonomy.level": ["suggest", "propose", "act"],
  "branch.mode": ["branch", "worktree", "auto"],
  "routing.default_tier": ["auto", "trivial", "standard", "complex", "critical"],
  "tokens.mode": ["soft", "hard"],
  "routing.mode": ["soft", "hard"],
  "routing.auto": ["off", "suggest", "open", "start"],
  "trail.mode": ["soft", "hard"],
  "verify.mode": ["soft", "hard"],
  "tdd.mode": ["soft", "hard"],
  "verify.require_review_evidence": ["off", "agent", "signed"],
  "style.tone": ["normal", "structured", "detailed", "verbose"],
  "style.mode": ["soft", "hard", "off"],
  "pr.open": ["ask", "auto"],
  "pr.mode": ["draft", "ready"],
  "pr.after_merge": ["ask", "deny", "off"],
  "models.mode": ["single", "routed"],
  "knowledge.store": ["repo", "vault", "both"],
  "release.flow": ["main", "release-branch"],
  "safety.push": ["never", "ask", "allow"],
  "safety.rm_rf": ["target", "ask", "deny"],
  "logging.level": ["debug", "info", "warn"],
  "bus.transport": ["fs", "git", "github"],
  "runners.default": ["worktree", "session", "subagent"],
  "context.autocompact": ["inherit", "on", "off"],
};

// One plain sentence per key, shown beside it in the settings dashboard. A test fails when a
// key above has none (and when one stays after its key is gone).
export const DESCRIPTIONS: Record<string, string> = {
  "features.grilling": "Questions the agent asks you before it plans a complex or critical task.",
  "features.tdd": "Write a failing test before the code on standard and bigger tasks.",
  "features.code_review": "A code review is a required check before a task counts as verified.",
  "features.security_review": "A security review is a required check before a task counts as verified.",
  "features.verify_hook": "Block the agent from stopping while the task is not verified.",
  "features.budgets": "Warn when a task uses more tokens than its tier allows.",
  "features.compact_nudge": "Suggest compacting the conversation when the context window fills up.",
  "features.style_hook": "Check replies against the tone and word limit in [style].",
  "features.format_hook": "Run the project formatter after each edit.",
  "features.trail": "Look up code with Trail (code map) before reading files.",
  "features.obsidian": "Allow notes and learnings to be written to your Obsidian vault.",
  "features.metrics": "Record one line of metrics per finished task in .saw/metrics.jsonl.",
  "features.dashboard": "Allow saw dashboard to build this page and the static report.",
  "features.bus_github": "Allow the github bus transport: threads mirrored as issue comments (off by default).",
  "features.retro": "Allow saw retro to turn repeated check failures into proposals.",
  "features.audit": "Suggest whole-project auditors on critical, hardening and audit tasks.",
  "features.worktrees": "Allow separate git worktrees for big tasks. Off: saw guard denies git worktree add.",
  "features.parallel_sessions": "Allow the agent to start other Claude sessions. Off: saw guard denies them.",
  "features.branch_guard": "Never work on the base branch: tasks branch off it and commits there are denied.",
  "features.unslop": "Add the unslop skill as a step in the design playbook.",
  "features.brag": "Offer a launch-video step after a feature or foundation PR merges.",
  "features.docs_step": "Feature and foundation tasks end with a docs step.",
  "features.living_docs": "Flag blank docs, and code changes that come with no docs change.",
  "features.implementer": "A separate implementer agent writes each planned unit; the main session plans and reviews.",
  "features.about_me": "Add a summary of your about-me profile to each session's context.",
  "features.recommend": "Suggest MCP servers and skills when the prompt or project needs them.",
  "features.skill_finder": "When a task ends, suggest up to three catalog skills that fit it.",
  "features.advisor": "Use Claude Code's advisor model, and require an advisor check before a PR.",
  "features.task_skills": "Name the skills that fit the task's playbook when it starts.",
  "features.insights": "Retro proposals, metrics and the audit log together (sets retro, metrics and audit).",
  "features.context": "Context care together: the style check, the compact nudge and budgets (sets style_hook, compact_nudge and budgets).",
  "pipeline.stages": "Optional task stages: grill (question the plan), skills (name the playbook's skills), docs (end with a docs step).",
  "task_skills.plan": "Skills for every complex or critical task.",
  "task_skills.foundation": "Skills for foundation tasks.",
  "task_skills.design": "Skills for design tasks.",
  "task_skills.feature": "Skills for feature tasks.",
  "task_skills.integration": "Skills for integration tasks.",
  "task_skills.debug": "Skills for debug tasks.",
  "task_skills.spike": "Skills for spike tasks.",
  "task_skills.hardening": "Skills for hardening tasks.",
  "task_skills.audit": "Skills for audit tasks.",
  "advisor.model": "The model the advisor asks.",
  "recommend.mode": "auto: the agent offers to install a recommendation. manual: it only shows the command.",
  "recommend.mcp": "Recommend MCP servers.",
  "recommend.skills": "Recommend skills.",
  "pre_pr.skills": "Skills that must run before a PR. Each becomes a required check.",
  "pre_pr.tiers": "The tiers the pre-PR skills apply to.",
  "project.type": "What kind of project this is. Picks the default checks and playbooks.",
  "org.enabled": "Open each task as a work item on a process (org.default_process) with a role.",
  "org.business": "The business this project belongs to. Its business.toml applies only if it lists this project.",
  "org.default_team": "The team new work items go to. Empty: none.",
  "org.default_process": "The process new work items follow. sdlc-v1 is today's tier paths.",
  "org.max_concurrent": "The most agents saw org tick keeps running at once.",
  "sdlc.max_rework": "How many times verify or review may send an item back to build before it escalates to you.",
  "org.tick_seconds": "Seconds between dispatch passes in saw org run.",
  "org.max_retries": "Crashed runs of one item before it is blocked and escalated.",
  "org.budget_usd": "The business's spend cap across all roles, in USD. 0: no cap.",
  "runners.default": "The runner a role uses when its file names none: worktree, session or subagent.",
  "runners.worktree.enabled": "Allow the worktree runner (headless claude in its own git worktree).",
  "runners.session.enabled": "Allow the session runner (headless claude in this checkout).",
  "runners.subagent.enabled": "Allow the subagent runner (a subagent of the current session).",
  "bus.transport": "Where the message bus and board sync: fs (local only), git (the bus.branch orphan branch) or github (needs features.bus_github).",
  "bus.branch": "The orphan branch the git transport syncs on. Never main or the base branch.",
  "bus.retention_days": "Days a done item's threads are kept before saw bus prune removes them. 0 keeps them forever.",
  "board.lease_minutes": "How long a claim on a board item lasts before it returns to ready.",
  "autonomy.level": "How much the agent does without asking: suggest, propose or act.",
  "autonomy.actions.commit": "Committing: never, ask, propose or allow.",
  "autonomy.actions.push": "Pushing: never, ask, propose or allow.",
  "autonomy.actions.open_pr": "Opening a pull request: never, ask, propose or allow.",
  "autonomy.actions.add_dependency": "Adding a dependency: never, ask, propose or allow.",
  "autonomy.actions.self_improve": "Changing the workflow's own rules or skills: never, ask, propose or allow.",
  "autonomy.actions.edit_global": "Editing your global Claude or saw settings: never, ask, propose or allow.",
  "autonomy.actions.spawn_sessions": "Starting other sessions: never, ask, propose or allow.",
  "autonomy.actions.bus_post": "Posting bus records to the github mirror: never, ask, propose or allow.",
  enforcement: "One switch for the six mode keys. strict makes them all hard, relaxed all soft, custom leaves each as set.",
  automation: "How much saw does on its own. auto: tasks open themselves, checks are enforced, reviews and commits run without asking. assisted: v1 behaviour. manual: off.",
  "branch.base": "The branch tasks branch off and never edit directly. auto detects the repo's default branch.",
  "branch.types": "Prefixes a branch name may use, as in feat/my-change.",
  "branch.enforce_names": "Deny creating or pushing a branch whose name doesn't follow <type>/<description>.",
  "branch.protected": "Branches changed only through a PR (glob patterns; <default> is branch.base). saw branch allow lets one change through.",
  "branch.fast_forward": "Fetch and fast-forward the branch when a task starts and the tree is clean. Never rebases.",
  "trail.mode": "hard: deny raw grep and cat on source until trail has run in the task, and warn on every prompt while trail is missing.",
  "branch.mode": "Where a task works: a branch, a worktree, or auto (worktree for complex and critical).",
  "routing.default_tier": "The tier for a task when the agent is not told one. auto lets it classify.",
  "routing.always_grill": "Tiers that always get questions before planning.",
  "routing.mode": "hard: no edits to project files until a task is open. soft: a reminder only.",
  "routing.auto": "With no task open: suggest a task line, open one for the agent to confirm, start one outright, or do nothing.",
  "routing.trivial_max_files": "A task that changes more files than this is at least standard.",
  "routing.trivial_max_lines": "A task that changes more lines than this is at least standard.",
  "routing.critical_paths": "A change to a file matching one of these globs makes the task critical.",
  "tdd.mode": "hard: code edits are denied until a test has failed since the task started. soft: a step only.",
  "tdd.playbooks": "Playbooks that need a failing test first.",
  "tokens.mode": "hard: stop at the token budget. soft: warn only.",
  "tokens.warn_at": "Share of the budget at which to warn, from 0 to 1.",
  "tokens.budget.trivial": "Token budget for a trivial task.",
  "tokens.budget.standard": "Token budget for a standard task.",
  "tokens.budget.complex": "Token budget for a complex task.",
  "tokens.budget.critical": "Token budget for a critical task.",
  "models.mode": "single: every agent inherits the session model. routed: each role uses its own tier.",
  "models.cheap": "The model for the cheap tier.",
  "models.mid": "The model for the mid tier.",
  "models.strong": "The model for the strong tier.",
  "models.roles.explore": "Tier for exploring the code.",
  "models.roles.research": "Tier for research.",
  "models.roles.implement": "Tier for writing code.",
  "models.roles.architect": "Tier for design decisions.",
  "models.roles.review": "Tier for code review.",
  "models.roles.security_review": "Tier for security review.",
  "models.roles.ui_verify": "Tier for checking a UI in a browser.",
  ...Object.fromEntries(
    ["trivial", "standard", "complex", "critical"].flatMap((t) => [
      [`models.roles.implementer.${t}`, `Model or tier that writes the code on ${t} tasks. Empty uses models.roles.implement.`],
      [`models.roles.reviewer.${t}`, `Model or tier for the code and security reviewers on ${t} tasks. Empty uses models.roles.review.`],
      [`models.roles.second_opinion.${t}`, `Model or tier for an extra reviewer pass on ${t} tasks. Empty: none.`],
      [`budgets.task.${t}`, `Most a headless ${t} task may spend, in dollars. 0: no cap.`],
    ]),
  ),
  "budgets.daily_usd": "Most headless runs in this project may spend in one day, in dollars. 0: no cap.",
  "budgets.max_turns": "Most turns a headless run may take. 0: no cap.",
  "verify.require_review_evidence": "What a review check needs besides the agent's word: nothing, a report from this task, a review session, or a verdict signed by a reviewer subagent.",
  "verify.mode": "hard: commit, push and PR are denied until the task is verified. soft: the stop gate only.",
  "verify.max_review_rounds": "Signed verdicts a reviewer may give on one task without a pass before it stops: the guard then denies launching that reviewer again and committing or pushing, a later verdict isn't recorded, and the agent asks you one question: run another round (`saw task reopen <check>`) or accept as verified (`saw task waive <check>`). Only you can reopen or waive. 0 = no cap.",
  "verify.stop_block_cap": "Stop blocks in a row before Claude Code lets the agent stop anyway (saw sync writes CLAUDE_CODE_STOP_HOOK_BLOCK_CAP). 0 = Claude Code's default.",
  "verify.allow_unconfigured": "Required checks that may have no command without blocking verified.",
  "verify.low_risk.paths": "Globs of low-risk files. A diff touching only these (and nothing excluded or sensitive) owes verify.low_risk.run instead of its tier's checks. [] turns the lane off.",
  "verify.low_risk.exclude": "Globs never low risk, even when they match verify.low_risk.paths: files that change behaviour (skills, agents, hooks, prompts, CLAUDE.md, CI).",
  "verify.low_risk.run": "Checks a low-risk diff still owes (for example a link check). [] = none.",
  "verify.low_risk.trivial_max_lines": "A trivial-tier diff of at most this many changed lines, with no sensitive or data path, is low risk too. 0 = off.",
  "verify.trivial.run": "Checks a trivial task needs.",
  "verify.standard.run": "Checks a standard task needs.",
  "verify.complex.extends": "The tier whose checks a complex task starts from.",
  "verify.complex.run": "Checks a complex task needs on top of that tier.",
  "verify.critical.extends": "The tier whose checks a critical task starts from.",
  "verify.critical.run": "Checks a critical task needs on top of that tier.",
  "context.agents_md_max_lines": "Longest AGENTS.md saw lint-context accepts.",
  "context.claude_md_max_lines": "Longest CLAUDE.md saw lint-context accepts.",
  "context.window_tokens": "Size of the context window, in tokens.",
  "context.suggest_compact_at": "Shares of the window at which to suggest compacting, each once per session.",
  "context.handoff_at": "Share of the window at which to write a handoff note.",
  "context.autocompact": "Claude Code's auto-compact: inherit leaves it alone, on or off sets it.",
  "context.autocompact_window": "Tokens at which auto-compact starts, 100000 to 1000000. 0 leaves it alone.",
  "output.quiet": "Show only a short result for checks; the full log goes to a file.",
  "output.max_lines": "Most lines of a check's output to show.",
  "output.full_logs": "Folder for the full logs.",
  "output.rewrite_commands": "Run a command that is exactly a configured check as saw run instead.",
  "style.tone": "Shape of replies: normal, structured, detailed or verbose.",
  "style.max_words": "Longest reply in words. Code blocks do not count.",
  "style.by_tier.trivial": "Word limit for trivial tasks. 0 uses max_words.",
  "style.by_tier.standard": "Word limit for standard tasks. 0 uses max_words.",
  "style.by_tier.complex": "Word limit for complex tasks. 0 uses max_words.",
  "style.by_tier.critical": "Word limit for critical tasks. 0 uses max_words.",
  "style.mode": "soft: a reply over the limit gets a one-line reminder on the next turn. hard: the limit is restated every turn. Never blocks.",
  "plan.max_usd": "Most saw plan's planning session may spend, in dollars.",
  "plan.queue": "File saw plan writes its [proposed] queue items to.",
  "review.auto": "Start the reviews on their own when an implementor reports done.",
  "review.max_turns": "Turns each saw agent (reviewers, researcher, implementer) may take before Claude Code stops it (maxTurns). 0 keeps each agent file's own value.",
  "pr.open": "Opening a PR: ask first, or auto.",
  "pr.mode": "Open a PR as a draft or ready for review.",
  "pr.autofix": "Let Claude Code's Auto-fix push fixes to the PR.",
  "pr.required": "Commits on an unprotected branch that no PR covers get a nudge (capped) before the task counts as done.",
  "pr.after_merge": "A commit or push on a branch whose PR was merged or closed: ask, deny, or off. Skipped without gh.",
  "orchestrator.require_plan_mode": "The orchestrator plans in plan mode first.",
  "orchestrator.review_docs_first": "The orchestrator has the docs reviewed before any code.",
  "orchestrator.max_usd": "Hard budget for one orchestrated batch, in dollars.",
  "safety.redact": "Deny hardcoded secrets in edits, and hide secrets in MCP tool output behind placeholders.",
  "context.force_at": "Share of the window at which saw holds edits until /compact, /clear or saw context continue. 0 is off.",
  "knowledge.store": "Where learnings are kept: in the repo, in your vault, or both.",
  "knowledge.vault_path": "Absolute path of your vault. Set it in the global or only-me layer.",
  "release.names": "Extra names of yours that saw sanitize flags before a repo goes public.",
  "release.flow": "main: release and tag on main. release-branch: cut on release/vX.Y.Z or hotfix/*.",
  "agents.enabled": "Coding agents this project supports. saw agents check verifies each reads AGENTS.md.",
  "logging.enabled": "Write the event log to .saw/events.jsonl.",
  "logging.level": "debug adds chatty events, info is the normal timeline, warn keeps only blocks and failures.",
  "dashboard.panels": "Statistics panels to show, in order.",
  "dashboard.port": "Port for saw dashboard --serve on 127.0.0.1.",
  "dashboard.events_limit": "How many recent events the timeline shows.",
  "dashboard.output": "Where saw dashboard writes the static page.",
  "dashboard.obsidian_note": "Also write the panels as a Markdown note at this path. Empty: off.",
  "audit.auditors": "Skills that audit the whole project.",
  "audit.triggers": "Tiers and playbooks that run the auditors.",
  "audit.token_budget": "Token budget for the auditors.",
  "repo.enabled": "Allow saw repo to plan and apply the GitHub settings below.",
  "repo.merge.squash": "Allow squash merges.",
  "repo.merge.merge_commit": "Allow merge commits.",
  "repo.merge.rebase": "Allow rebase merges.",
  "repo.merge.delete_branch_on_merge": "Delete the branch after its PR merges.",
  "repo.merge.auto_merge": "Allow auto-merge on PRs.",
  "repo.protect.branch": "The branch to protect, and the one PRs target. auto follows branch.base.",
  "repo.protect.require_pr": "Changes to that branch need a pull request.",
  "repo.protect.required_approvals": "Approvals a PR needs before it can merge.",
  "repo.protect.required_checks": "CI checks that must pass before merging.",
  "repo.protect.block_force_push": "Block force pushes to that branch.",
  "repo.security.secret_scanning": "Turn on GitHub secret scanning.",
  "repo.security.push_protection": "Block pushes that contain a secret.",
  "repo.security.dependabot_alerts": "Turn on Dependabot alerts.",
  "repo.security.dependabot_fixes": "Turn on Dependabot security updates.",
  "repo.labels": "Labels the repo should have.",
  "retro.repeat_threshold": "A check that fails in this many tasks becomes a proposal.",
  "retro.proposals_dir": "Folder for retro proposals.",
  "evals.baseline": "File with the eval results to compare against.",
  "evals.max_token_increase": "Largest rise in tokens, as a share, before saw eval reports a regression.",
  "evals.runs": "How many times to run each eval.",
  "deps.lock": "File that pins third-party skills and plugins.",
  "deps.allowed_licences": "Licences allowed for dependencies.",
  "safety.push": "Pushing to a remote: never, ask or allow.",
  "safety.destructive_approval": "Always ask before destructive commands such as git reset --hard.",
  "safety.deploy_approval": "Always ask before deploy commands.",
  "safety.no_secrets": "Block commands that read or copy secrets files.",
  "safety.deny": "Command fragments that are always blocked (the rm -rf entry is judged by safety.rm_rf).",
  "safety.rm_rf": "Recursive deletes: target (by what they delete), ask (always ask) or deny (always deny).",
};
