// Task state, check runs and the Stop-hook gate. A check counts only if it ran
// (or was recorded) after the current task started: evidence from this task.
// Tasks are anchored to a position in checks.jsonl, not a timestamp, so a
// result written in the same millisecond as the start can't leak in.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { prNudge } from "./protected-branch";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Table } from "./defaults";
import { statePath as sessionFile } from "./session-state";
import { advisorModel } from "./skills";
import { branchSettings } from "./branch";
import { keyedDigest, reportVerdict, sameDigest } from "./signing-key";
import { DATA, reviewCap, REVIEW_CHECKS, REVIEWER_CHECKS, reviewerAdvice, reviewersToRun, reviewRounds, runningReviewers, waivedReviews, selectReviewers, SENSITIVE, signedMode, signedVerdict, type Reviewers } from "./signed-review";

export const TIERS = ["trivial", "standard", "complex", "critical"] as const;
export const PHASES = ["plan", "implement", "review"] as const;
export const PLAYBOOKS = ["foundation", "design", "feature", "integration", "debug", "spike", "hardening", "audit"] as const;

export interface Task {
  tier: string;
  playbook: string;
  started: string;
  // Lines already in checks.jsonl when the task started; only later lines count.
  from: number;
  // Session transcript, saved by the Stop hook, for the token tally at task end.
  transcript?: string;
  // Per-task style override ("this task: tone=verbose"), set by saw task start.
  style?: { tone?: string; max_words?: number };
  // Where the task is (saw task phase): implement makes the implementer edit guard deny.
  phase?: (typeof PHASES)[number];
  // HEAD when the task started: the tier floor measures the diff from here.
  base?: string;
  // Blob hashes of files already changed when the task started: the floor ignores them until they change again.
  baseDirty?: Record<string, string>;
  // The session that owns the task, stamped by a hook (see staleTask).
  session?: string;
  // Opened by routing.auto = "open" from the prompt alone: the agent confirms it with
  // saw task retier or saw task start before the verify guard lets a commit through.
  provisional?: boolean;
  // routing.auto = "start": the tier and playbook came from the prompt rules, and
  // saw task reclassify may change them once (set when it has).
  reclassified?: boolean;
  // Acceptance criteria of the item being built (saw task start --accept, saw task
  // accept add), numbered from 1; each is recorded as check accept:<n>.
  accept?: string[];
  // The source repository the work ports from (saw task start --port-from): adds the port reviewer.
  port_from?: string;
  // org.enabled (plan 01): the process, role and team of the work item this task is. v1 ignores them.
  process?: string;
  role?: string;
  team?: string;
  // saw next (plan 14 WP12.4): the roadmap item (or ticket) this task builds, and its spec.
  // A Verified saw task end marks the item done and the spec shipped.
  feature?: string;
  spec?: string;
}

export interface CheckResult {
  name: string;
  status: "pass" | "fail";
  how: "ran" | "recorded";
  at: string;
  note?: string;
  // The review report that backs a recorded review (verify.require_review_evidence).
  report?: string;
}

export type Label = "Verified" | "Partially verified" | "Not verified" | "Blocked";

const dir = (cwd: string): string => join(cwd, ".saw");

export function startTask(cwd: string, tier: string, playbook: string, style?: Task["style"], accept: string[] = [], portFrom?: string, item?: { process: string; role: string; team?: string }): Task {
  if (!(TIERS as readonly string[]).includes(tier)) throw new Error(`tier must be one of ${TIERS.join(" | ")}`);
  if (!(PLAYBOOKS as readonly string[]).includes(playbook)) throw new Error(`playbook must be one of ${PLAYBOOKS.join(" | ")}`);
  const task: Task = { tier, playbook, started: new Date().toISOString(), from: checkLines(cwd).length };
  const head = git(cwd, ["rev-parse", "HEAD"]);
  if (head) task.base = head;
  const dirty = head ? dirtyBaseline(cwd) : undefined;
  if (dirty) task.baseDirty = dirty;
  if (style && (style.tone || style.max_words)) task.style = style;
  const criteria = accept.map(oneLine);
  if (criteria.some((a) => !a)) throw new Error("--accept needs a non-empty criterion");
  if (criteria.length) task.accept = criteria;
  if (portFrom !== undefined) {
    if (!portFrom.trim()) throw new Error("--port-from needs a repository");
    task.port_from = portFrom.trim();
  }
  if (item) Object.assign(task, item);
  mkdirSync(dir(cwd), { recursive: true });
  writeFileSync(join(dir(cwd), "task.json"), JSON.stringify(task, null, 2) + "\n");
  rmSync(join(dir(cwd), "untasked-edits"), { force: true });
  return task;
}

// routing.auto = "open": a task opened from the prompt alone, flagged provisional until
// the agent confirms it (saw task retier, or saw task start with its own choice).
// editedPath: the edit that opened it (the post-edit hook runs after the write), so that
// file counts as this task's work, not as dirty before it started.
export function openProvisional(cwd: string, tier: string, playbook: string, editedPath?: string): Task {
  const task: Task = { ...startTask(cwd, tier, playbook), provisional: true };
  if (editedPath && task.baseDirty) {
    const key = relInside(repoTop(cwd) ?? cwd, resolve(cwd, editedPath)).split(sep).join("/");
    delete task.baseDirty[key];
    if (!Object.keys(task.baseDirty).length) delete task.baseDirty;
  }
  writeTask(cwd, task);
  return task;
}

// A saw project: one with workflow.toml. The plugin's hooks run in every repo,
// so routing is only enforced where the workflow was set up.
// Paths from hooks may name a symlinked or 8.3-short form of the cwd (macOS /var vs
// /private/var, Windows RUNNER~1), so compare canonical forms. The file may not
// exist yet, so canonicalise the nearest existing ancestor and re-append the rest.
function canonical(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(canonical(parent), abs.slice(parent.length).replace(/^[\\/]+/, ""));
  }
}

const relInside = (base: string, filePath: string): string => relative(canonical(base), canonical(resolve(base, filePath)));

export const isSawProject = (cwd: string): boolean => existsSync(join(cwd, "workflow.toml"));

// Whether an edit to filePath, with no task open, belongs to this project (see markUntaskedEdit).
export function editOpensProvisional(cwd: string, filePath?: string): boolean {
  if (!isSawProject(cwd) || currentTask(cwd)) return false;
  if (!filePath) return true;
  const rel = relInside(cwd, filePath);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

// Post-edit hook: remembers that files changed while no task was open.
// An edit in another repo (or ~/.claude) isn't this project's work: that repo's
// own task, if any, covers it, so it doesn't arm this project's Stop gate.
export function markUntaskedEdit(cwd: string, filePath?: string): void {
  if (!isSawProject(cwd) || currentTask(cwd)) return;
  if (filePath) {
    const rel = relInside(cwd, filePath);
    if (rel.startsWith("..") || isAbsolute(rel)) return;
  }
  mkdirSync(dir(cwd), { recursive: true });
  writeFileSync(join(dir(cwd), "untasked-edits"), new Date().toISOString() + "\n");
}

export function currentTask(cwd: string): Task | undefined {
  const path = join(dir(cwd), "task.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Task) : undefined;
}

export function setPhase(cwd: string, phase: string): Task {
  if (!(PHASES as readonly string[]).includes(phase)) throw new Error(`phase must be one of ${PHASES.join(" | ")}`);
  const task = currentTask(cwd);
  if (!task) throw new Error("no open task; start one with saw task start --tier <t> --playbook <p>");
  task.phase = phase as Task["phase"];
  writeFileSync(join(dir(cwd), "task.json"), JSON.stringify(task, null, 2) + "\n");
  return task;
}

// Puts a saved task back as the open one (saw resume).
// The resuming session adopts it: the next saw task hook stamps its session id.
export function restoreTask(cwd: string, task: Task): void {
  mkdirSync(dir(cwd), { recursive: true });
  const { session: _previous, ...rest } = task;
  writeFileSync(join(dir(cwd), "task.json"), JSON.stringify(rest, null, 2) + "\n");
}

const writeTask = (cwd: string, task: Task): void => writeFileSync(join(dir(cwd), "task.json"), JSON.stringify(task, null, 2) + "\n");

// A criterion on one line: it may come from a queue file, and a newline in it
// could forge lines in saw task report's PR section.
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

// saw task accept add: one more criterion on the open task; returns its number.
export function addAcceptance(cwd: string, criterion: string): number {
  const task = currentTask(cwd);
  if (!task) throw new Error("no task open");
  const text = oneLine(criterion);
  if (!text) throw new Error("the criterion is empty");
  task.accept = [...(task.accept ?? []), text];
  writeTask(cwd, task);
  return task.accept.length;
}

// Why saw task record accept:<n> is refused, or undefined when it may be recorded.
export function acceptanceProblem(task: Task, check: string, status: "pass" | "fail", note?: string): string | undefined {
  if (!check.startsWith("accept:")) return undefined;
  const m = /^accept:([1-9]\d*)$/.exec(check);
  const count = task.accept?.length ?? 0;
  if (!m || Number(m[1]) > count) return `${check}: unknown criterion; the task has ${count ? `criteria 1-${count}` : "no acceptance criteria"}`;
  if (status === "pass" && !(note ?? "").trim()) return `${check} pass needs --note saying how it was shown (a command, a test name)`;
  return undefined;
}

export interface Acceptance {
  n: number;
  text: string;
  result: "pass" | "fail" | "missing";
  note?: string;
}

// Each criterion of the task with its latest recorded result.
export function acceptanceResults(cwd: string, task: Task, results = checksSince(cwd, task.from)): Acceptance[] {
  return (task.accept ?? []).map((text, i) => {
    const r = results.get(`accept:${i + 1}`);
    return { n: i + 1, text, result: r ? r.status : "missing", ...(r?.note ? { note: r.note } : {}) };
  });
}

// Records which session owns the open task (from a hook: the CLI never sees the session id).
// An owned task keeps its owner unless `force` (saw resume adopting it).
export function setTaskSession(cwd: string, sessionId: string, force = false): void {
  const task = currentTask(cwd);
  if (!task || (task.session && !force) || task.session === sessionId) return;
  writeTask(cwd, { ...task, session: sessionId });
}

// An open task that another session started and nobody has resumed. A task with
// no recorded session (started outside a hook, or by an older saw) counts as current.
export function staleTask(cwd: string, sessionId: string | undefined): Task | undefined {
  const task = currentTask(cwd);
  return task?.session && sessionId && task.session !== sessionId ? task : undefined;
}

export const staleMessage = (task: Task): string =>
  `an open ${task.tier}/${task.playbook} task (started ${task.started.slice(0, 16).replace("T", " ")}) belongs to another session: run \`saw task adopt\` to take it over (you approve it), or \`saw task end --reason "<why>"\` to close it`;

export interface UnverifiedExit {
  label: string;
  reason: string;
  tier: string;
  playbook: string;
  at: string;
}

// `saw task end` on a task that isn't Verified leaves this for the next session-start to show once.
// A file, not an event: [logging] may be off.
const unverifiedPath = (cwd: string): string => join(dir(cwd), "unverified-exit.json");

export function noteUnverifiedExit(cwd: string, entry: UnverifiedExit): void {
  mkdirSync(dir(cwd), { recursive: true });
  writeFileSync(unverifiedPath(cwd), JSON.stringify(entry, null, 2) + "\n");
}

export function takeUnverifiedExit(cwd: string): UnverifiedExit | undefined {
  try {
    const entry = JSON.parse(readFileSync(unverifiedPath(cwd), "utf8")) as UnverifiedExit;
    rmSync(unverifiedPath(cwd), { force: true });
    return typeof entry?.label === "string" && typeof entry?.reason === "string" ? entry : undefined;
  } catch {
    return undefined;
  }
}

export function endTask(cwd: string): void {
  rmSync(join(dir(cwd), "task.json"), { force: true });
  // A closed task has nothing to resume.
  rmSync(join(dir(cwd), "handoff.json"), { force: true });
  rmSync(join(dir(cwd), "status.json"), { force: true });
}

export function recordCheck(cwd: string, result: Omit<CheckResult, "at">): void {
  mkdirSync(dir(cwd), { recursive: true });
  appendFileSync(join(dir(cwd), "checks.jsonl"), JSON.stringify({ ...result, at: new Date().toISOString() }) + "\n");
}

// Every result since the task started, oldest first.
export function checkResults(cwd: string, from: number): CheckResult[] {
  const lines = checkLines(cwd);
  // The log was truncated or deleted mid-task: everything in it is new.
  return lines.slice(from > lines.length ? 0 : from).map((line) => JSON.parse(line) as CheckResult);
}

// Latest result per check since the task started.
export function checksSince(cwd: string, from: number): Map<string, CheckResult> {
  return new Map(checkResults(cwd, from).map((r) => [r.name, r]));
}

export function saveTranscript(cwd: string, task: Task, transcript: string): void {
  if (task.transcript === transcript) return;
  writeFileSync(join(dir(cwd), "task.json"), JSON.stringify({ ...task, transcript }, null, 2) + "\n");
}

function checkLines(cwd: string): string[] {
  const path = join(dir(cwd), "checks.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim());
}

// verify.<tier>.run, following `extends`.
export function requiredChecks(config: Table, tier: string, seen = new Set<string>()): string[] {
  const verify = (config.verify ?? {}) as Record<string, { run?: string[]; extends?: string }>;
  const entry = verify[tier];
  if (!entry || seen.has(tier)) return [];
  seen.add(tier);
  const parent = entry.extends ? requiredChecks(config, entry.extends, seen) : [];
  // features.code_review / security_review / docs_step off: those checks aren't required.
  const features = (config.features ?? {}) as Record<string, boolean>;
  return [...new Set([...parent, ...(entry.run ?? [])])].filter((c) => !(c in REVIEW_FEATURES) || features[REVIEW_FEATURES[c]!] !== false);
}

const REVIEW_FEATURES: Record<string, string> = { code_review: "code_review", security_review: "security_review", docs: "docs_step", advisor: "advisor" };

// Playbooks that ship something users read about; only these owe the docs check.
const DELIVERS = ["feature", "foundation"];
// Playbooks that may change the public surface without shipping a feature.
const SURFACE_PLAYBOOKS = ["debug", "integration", "hardening"];

// The checks a task owes: its tier's, minus docs for playbooks that deliver nothing.
export const taskChecks = (config: Table, tier: string, playbook: string): string[] => [
  ...requiredChecks(config, tier).filter((c) => c !== "docs" || DELIVERS.includes(playbook)),
  ...prePrSkills(config, tier).map((s) => `skill:${s}`),
];

// [pre_pr] skills: skills that must run (and be recorded) before the PR on these tiers.
export function prePrSkills(config: Table, tier: string): string[] {
  const pre = (config.pre_pr ?? {}) as { skills?: string[]; tiers?: string[] };
  return (pre.tiers ?? []).includes(tier) ? (pre.skills ?? []).filter((s) => /^[\w:./-]+$/.test(s)) : [];
}

// The tier for `saw task start`: --tier, else routing.default_tier unless it's "auto".
export function pickTier(config: Table, flag: string | undefined): string {
  if (flag) return flag;
  const d = ((config.routing ?? {}) as { default_tier?: string }).default_tier;
  if (d && d !== "auto") return d;
  throw new Error("--tier is required (routing.default_tier is auto)");
}

// [tdd] mode hard: saw guard holds code edits until a test run fails (tests-first.ts).
export function tddSettings(config: Table): { hard: boolean; playbooks: string[] } {
  const on = ((config.features ?? {}) as Record<string, boolean>).tdd;
  const t = (config.tdd ?? {}) as { mode?: string; playbooks?: string[] };
  return { hard: !!on && t.mode === "hard", playbooks: t.playbooks ?? [] };
}

// Lifecycle steps `saw task start` prints for the agent, from [features] and [routing].
// [task_skills]: the playbook's skills, plus "plan" for complex and critical tasks.
export function taskSkills(config: Table, tier: string, playbook: string): string[] {
  const map = (config.task_skills ?? {}) as Record<string, string[]>;
  const plan = tier === "complex" || tier === "critical" ? map.plan ?? [] : [];
  return [...new Set([...plan, ...(map[playbook] ?? [])])];
}

export function taskSteps(config: Table, tier: string, playbook = "feature"): string[] {
  const features = (config.features ?? {}) as Record<string, boolean>;
  const grill = ((config.routing ?? {}) as { always_grill?: string[] }).always_grill ?? [];
  const steps: string[] = [];
  if (features.grilling && grill.includes(tier)) steps.push("grilling first");
  if (features.trail) steps.push("trail ask/skeleton before reading code");
  if (features.tdd && tier !== "trivial") {
    const tdd = tddSettings(config);
    const enforced = tdd.hard && tdd.playbooks.includes(playbook) && !!((config.checks ?? {}) as Record<string, unknown>).test;
    steps.push(enforced ? "tests first: write the failing tests from the plan, run `saw run test` and see it fail, then write the code (saw guard holds code edits until then)" : "tdd (failing test first)");
  }
  const big = tier === "complex" || tier === "critical";
  if (features.branch_guard && tier !== "trivial") steps.push(`own branch off ${branchSettings(config).base} (saw task start --branch <type>/<kebab>)`);
  if (features.worktrees && big) steps.push("one worktree per task");
  if (features.parallel_sessions && big) steps.push("split independent steps into sessions (autonomy.actions.spawn_sessions)");
  if (features.implementer && tier !== "trivial") steps.push("after the plan: run `saw task phase implement` and hand each unit to the implementer agent (models.roles.implement), then `saw task phase review` and review its diff here");
  if (features.unslop && playbook === "design") steps.push("unslop polish pass before screenshots");
  const delivers = DELIVERS.includes(playbook);
  if (features.living_docs && !delivers && SURFACE_PLAYBOOKS.includes(playbook)) steps.push("living docs: if this changes commands, settings or APIs: update docs/reference/ (and glossary.md / conventions.md / learnings/ where they're affected)");
  if (features.docs_step && delivers) steps.push("docs step: write the docs in the Diataxis split (tutorial, how-to, reference, explanation; /docs-setup-or-review replaces this step in plan 15 stage 3); mattpocock-skills:writing-for-agents for AGENTS.md, CLAUDE.md and skill files" +
    (taskChecks(config, tier, playbook).includes("docs") ? "; then saw task record docs pass --note \"<files>\" (or --note \"none needed: <why>\")" : ""));
  if (features.brag && delivers) steps.push("optional after the PR merges: a launch video with the brag skill");
  if (taskChecks(config, tier, playbook).includes("advisor")) {
    const model = advisorModel(config);
    steps.push(`advisor: after the plan and before reporting done, call the advisor tool (${model}); then saw task record advisor pass --note "<its advice, and what you did>"`);
  }
  if (features.task_skills && tier !== "trivial") {
    const fit = taskSkills(config, tier, playbook);
    if (fit.length) steps.push(`skills that fit (run each where it helps): ${fit.join(", ")}`);
  }
  for (const skill of prePrSkills(config, tier)) steps.push(`before the PR, required: run the ${skill} skill, then saw task record skill:${skill} pass --note "<result>"`);
  const checks = taskChecks(config, tier, playbook);
  steps.push(checks.length ? `checks: ${checks.join(", ")}` : "checks: none");
  const audit = (config.audit ?? {}) as { auditors?: string[]; triggers?: string[]; token_budget?: number };
  const triggered = (audit.triggers ?? []).some((t) => t === tier || t === playbook);
  if (features.audit && triggered && audit.auditors?.length) {
    steps.push(`audit: ${audit.auditors.join(", ")} (≤${audit.token_budget} tokens each; findings in one list)`);
  }
  return steps;
}

// Checks judged by the agent and recorded with `saw task record`; every other
// check needs a command in [checks] and only counts when `saw run` ran it.
export const JUDGEMENT_CHECKS = ["code_review", "security_review", "scope_review", "data_review", "port_review", "threat_model", "rollback_plan", "docs", "advisor"];

export interface Status {
  label: Label;
  passed: string[];
  failed: string[];
  missing: string[];
  // Required mechanical checks with no command configured: Not verified ("not configured").
  unconfigured: string[];
  // Required mechanical checks with no command, waived by verify.allow_unconfigured.
  waived: string[];
  // Set when the task's tier is below the diff's floor: the task can't be Verified.
  floor?: string;
  // The task's acceptance criteria (absent when it has none): one failing blocks, one unrecorded keeps it from Verified.
  acceptance?: Acceptance[];
  // verify.require_review_evidence = "signed": the reviewers this diff needs, and the ones skipped and why.
  reviewers?: Reviewers;
  // verify.max_review_rounds reached without a pass: no longer held by saw; the owner decides at commit.
  capped?: string[];
  // Checks the owner waived for this task (saw task waive), with their reason.
  overridden?: { check: string; reason: string }[];
  // verify.low_risk: why the tier's checks were skipped (only verify.low_risk.run is owed).
  lowRisk?: string;
}

interface LowRisk {
  paths?: string[];
  exclude?: string[];
  run?: string[];
  trivial_max_lines?: number;
}
const lowRiskSettings = (config: Table): LowRisk => ((config.verify ?? {}) as { low_risk?: LowRisk }).low_risk ?? {};
const globs = (list: unknown): InstanceType<typeof Bun.Glob>[] => (Array.isArray(list) ? list : []).filter((g) => typeof g === "string" && g).map((g) => new Bun.Glob(g));

// Only judged from the repository's top: from a sub-project, untracked files elsewhere
// in the repository would go unseen.
export const atRepoTop = (cwd: string): boolean => {
  const top = repoTop(cwd);
  return !top || canonical(top) === canonical(cwd);
};

// The open task's low-risk reason, over its diff plus every change no Verified task
// covers, so code left dirty before the task started still keeps it gated.
function taskLowRisk(cwd: string, config: Table, task: Task): string | undefined {
  const diff = taskDiff(cwd, task);
  if (!diff || !atRepoTop(cwd)) return undefined;
  // Files it can't measure count 0 lines, which the trivial rule rejects: changes from
  // before the task, and untracked files (binaries, large or past the read cap).
  const all = new Map(diff);
  for (const p of unverifiedChanges(cwd)) if (!all.has(p)) all.set(p, 0);
  for (const p of (git(cwd, ["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n").filter(Boolean)) if (all.has(p)) all.set(p, 0);
  return lowRiskReason(config, task.tier, all);
}

// The checks a low-risk diff still owes.
export const lowRiskRun = (config: Table): string[] => (Array.isArray(lowRiskSettings(config).run) ? lowRiskSettings(config).run! : []).filter((c) => typeof c === "string");

// Why this diff (path -> changed lines) is low risk, or undefined when it isn't: every
// path matches verify.low_risk.paths, or the tier is trivial and the diff is within
// verify.low_risk.trivial_max_lines with no data path; and no path is excluded,
// sensitive (auth, crypto, secrets, CI) or in routing.critical_paths. An empty diff
// isn't low risk: there's nothing to judge.
export function lowRiskReason(config: Table, tier: string, diff: Map<string, number>): string | undefined {
  const lr = lowRiskSettings(config);
  const paths = [...diff.keys()];
  if (!paths.length) return undefined;
  const exclude = globs(lr.exclude);
  const critical = globs(((config.routing ?? {}) as { critical_paths?: string[] }).critical_paths);
  if (paths.some((p) => SENSITIVE.test(p) || exclude.some((g) => g.match(p)) || critical.some((g) => g.match(p)))) return undefined;
  const include = globs(lr.paths);
  const owes = lowRiskRun(config);
  const tail = owes.length ? `; owes ${owes.join(", ")} (verify.low_risk.run)` : "; tests and reviews skipped";
  if (include.length && paths.every((p) => include.some((g) => g.match(p)))) {
    return `low-risk: docs-only change (${paths.length} file(s) match verify.low_risk.paths)${tail}`;
  }
  const max = Number(lr.trivial_max_lines ?? 0);
  let lines = 0;
  for (const n of diff.values()) lines += n;
  // A binary file counts 0 lines, so it never passes; routing.trivial_max_files still applies.
  const maxFiles = Number(((config.routing ?? {}) as { trivial_max_files?: number }).trivial_max_files ?? 3);
  const counted = [...diff.values()].every((n) => n > 0);
  if (tier === "trivial" && max > 0 && counted && lines <= max && paths.length <= maxFiles && !paths.some((p) => DATA.test(p))) {
    return `low-risk: trivial change of ${lines} line(s) (verify.low_risk.trivial_max_lines ${max}), no sensitive or data paths${tail}`;
  }
  return undefined;
}

// Only reviews past verify.max_review_rounds keep the task from Verified.
export const onlyCapped = (s: Status): boolean =>
  !!s.capped?.length && !s.failed.length && !s.missing.length && !s.unconfigured.length && !s.floor && !(s.acceptance ?? []).some((a) => a.result !== "pass");

// verify.allow_unconfigured: checks that may have no command without blocking Verified.
const allowUnconfigured = (config: Table): string[] => {
  const v = ((config.verify ?? {}) as { allow_unconfigured?: unknown }).allow_unconfigured;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

function taskStatusOnce(cwd: string, config: Table, task: Task): Status {
  const results = checksSince(cwd, task.from);
  const commands = (config.checks ?? {}) as Record<string, string>;
  const allowed = allowUnconfigured(config);
  const status: Status = { label: "Verified", passed: [], failed: [], missing: [], unconfigured: [], waived: [] };
  const signed = signedMode(config);
  // verify.low_risk: a docs-only (or tiny trivial) diff owes verify.low_risk.run, not the tier's checks.
  const lowRisk = taskLowRisk(cwd, config, task);
  let names = lowRisk ? lowRiskRun(config) : taskChecks(config, task.tier, task.playbook);
  if (lowRisk) status.lowRisk = lowRisk;
  else if (signed) {
    // The diff decides which reviewers sign; the tier's code_review / security_review entries give way to them.
    status.reviewers = selectReviewers(cwd, config, task);
    names = [...names.filter((n) => !REVIEW_CHECKS.includes(n)), ...status.reviewers.checks];
  }
  const owner = waivedReviews(cwd, task);
  for (const name of names) {
    const mechanical = !JUDGEMENT_CHECKS.includes(name) && !name.startsWith("skill:");
    // saw task waive: the owner skipped this check on this task; it holds nothing.
    if (owner.has(name)) {
      (status.overridden ??= []).push({ check: name, reason: owner.get(name)! });
      continue;
    }
    if (mechanical && !commands[name]) {
      (allowed.includes(name) ? status.waived : status.unconfigured).push(name);
      continue;
    }
    if (signed && REVIEW_CHECKS.includes(name)) {
      // Only a reviewer subagent's signed verdict on the current tree passes; a recorded fail still fails.
      const v = signedVerdict(cwd, task, name);
      const cap = reviewCap(cwd, config, task, name);
      if (v !== "pass" && cap > 0 && reviewRounds(cwd, task, name).rounds >= cap) {
        // verify.max_review_rounds: this reviewer has had its rounds; the owner decides now.
        (status.capped ??= []).push(name);
        continue;
      }
      if (v === "pass") status.passed.push(name);
      else if (v === "fail" || results.get(name)?.status === "fail") status.failed.push(name);
      else status.missing.push(name);
      continue;
    }
    const r = results.get(name);
    if (!r || (mechanical && r.how !== "ran")) status.missing.push(name);
    else if (r.status === "pass") status.passed.push(name);
    else status.failed.push(name);
  }
  // A low-risk diff has no floor to meet: critical paths are never low risk.
  const low = lowRisk ? undefined : belowFloor(cwd, config, task);
  if (low) status.floor = low;
  const acc = task.accept?.length ? acceptanceResults(cwd, task, results) : [];
  if (acc.length) status.acceptance = acc;
  const accFailed = acc.some((a) => a.result === "fail");
  const accMissing = acc.some((a) => a.result === "missing");
  const anyPassed = status.passed.length > 0 || acc.some((a) => a.result === "pass");
  if (status.failed.length || accFailed) status.label = "Blocked";
  else if (status.floor || status.unconfigured.length) status.label = "Not verified";
  else if (status.missing.length || accMissing) status.label = anyPassed ? "Partially verified" : "Not verified";
  else if (status.capped?.length) status.label = "Partially verified";
  return status;
}

export const taskStatus = (cwd: string, config: Table, task: Task): Status => withGitMemo(() => taskStatusOnce(cwd, config, task));

// The trivial tier's mechanical checks (what every task owes) with no command and
// not waived by verify.allow_unconfigured: no task can be Verified until they're set.
export function noChecksWarning(config: Table): string | undefined {
  const commands = (config.checks ?? {}) as Record<string, unknown>;
  const allowed = allowUnconfigured(config);
  const missing = requiredChecks(config, "trivial").filter((n) => !JUDGEMENT_CHECKS.includes(n) && !(typeof commands[n] === "string" && (commands[n] as string).trim()) && !allowed.includes(n));
  if (!missing.length) return undefined;
  return `no command is set for ${missing.map((n) => `checks.${n}`).join(", ")}, so no task can be Verified. Ask the user to add one, e.g. \`saw config set checks.${missing[0]} "bun test"\` (any command that runs it), or to list checks that need none in verify.allow_unconfigured`;
}

// Why a task isn't Verified, for the Stop gate, the verify guard and saw task end.
export function statusProblems(s: Status): string {
  return [
    s.floor ? `tier too low: ${s.floor}` : "",
    s.failed.length ? `failed: ${s.failed.join(", ")}` : "",
    s.missing.length ? `not run: ${s.missing.join(", ")}` : "",
    s.capped?.length ? `review cap reached: ${s.capped.join(", ")} (verify.max_review_rounds; launch no more reviewers and ask the owner one question: "Run another round" (they run saw task reopen) or "Accept as verified, commit and push" (they run saw task waive))` : "",
    s.unconfigured.length ? `not configured: ${s.unconfigured.join(", ")} (set checks.<name> in workflow.toml, or list it in verify.allow_unconfigured)` : "",
    ...(s.acceptance ?? []).filter((a) => a.result !== "pass").map((a) => `accept:${a.n} ${a.result === "fail" ? "failed" : "not recorded"}`),
  ].filter(Boolean).join("; ");
}

// .saw/status.json: the open task's tier, playbook and verification label, for the
// mods (prompt band, workflow pane), which can read files but not run taskStatus.
// `started` ties it to one task, so a stale file is ignored. Removed with no task open.
// `known`: a status the caller already computed for the open task, so it isn't computed twice.
export function writeStatusFile(cwd: string, config: Table, known?: Status): void {
  const path = join(dir(cwd), "status.json");
  const task = currentTask(cwd);
  if (!task) {
    rmSync(path, { force: true });
    return;
  }
  try {
    const s = known ?? taskStatus(cwd, config, task);
    writeFileSync(path, JSON.stringify({ started: task.started, tier: task.tier, playbook: task.playbook, label: s.label, ...(task.provisional ? { provisional: true } : {}) }) + "\n");
  } catch {
    // Display only: a failed write never blocks a command or hook.
  }
}

export const EVIDENCE_CHECKS = ["code_review", "security_review"];

// verify.require_review_evidence: a passing review is recorded only with a
// review report from this task behind it. Returns the report to link, or the
// reason the record is refused. Recording a fail never needs evidence.
export function reviewEvidence(
  cwd: string,
  config: Table,
  task: Task,
  check: string,
  status: "pass" | "fail",
  reportFlag?: string,
): { report?: string; problem?: string } {
  const mode = ((config.verify ?? {}) as { require_review_evidence?: string }).require_review_evidence ?? "off";
  if (mode === "signed" && status === "pass" && REVIEW_CHECKS.includes(check)) {
    const agent = Object.entries(REVIEWER_CHECKS).find(([, c]) => c === check)?.[0] ?? "code-reviewer";
    return { problem: `verify.require_review_evidence is signed: only a reviewer subagent's signed verdict counts, not a record from this session. Run the ${agent} agent; its SubagentStop hook signs the verdict` };
  }
  if (mode === "off" || mode === "signed" || status === "fail" || !EVIDENCE_CHECKS.includes(check)) return {};
  const rel = (p: string): string => relative(cwd, p).replaceAll("\\", "/");
  if (reportFlag !== undefined) {
    const full = resolve(cwd, reportFlag);
    const r = relative(join(cwd, ".saw", "reviews"), full);
    if (!r || r.startsWith("..") || isAbsolute(r)) return { problem: `--report must be a file under .saw/reviews/ (got ${reportFlag})` };
    // One descriptor for the mtime check and the read, so the file can't be swapped between them.
    let fd: number;
    try {
      fd = openSync(full, "r");
    } catch {
      return { problem: `--report ${reportFlag} doesn't exist` };
    }
    let mtimeMs: number;
    let body: string;
    try {
      mtimeMs = fstatSync(fd).mtimeMs;
      body = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    // 2s of slack: file systems store mtimes coarser than task.started's milliseconds.
    if (mtimeMs < Date.parse(task.started) - 2000) return { problem: `--report ${reportFlag} was written before this task started` };
    const verdict = reportVerdict(body);
    if (verdict !== "pass") return { problem: `--report ${reportFlag} ${verdict ? "has verdict: fail" : "has no verdict: line"}, so it can't back a pass` };
    return { report: rel(full) };
  }
  return { problem: `verify.require_review_evidence is ${mode}: no review report from this task backs this pass; save the reviewer agent's report under .saw/reviews/ and pass it with --report <file>` };
}

// `saw task report`: the verification section of a PR description.
export function taskReport(cwd: string, config: Table, task: Task): string {
  const s = taskStatus(cwd, config, task);
  const results = checksSince(cwd, task.from);
  const line = (name: string, label: string): string => {
    const r = results.get(name);
    const extra = [r?.note, r?.report ? `report: \`${r.report}\`` : ""].filter(Boolean).join("; ");
    return `- ${label}: \`${name}\`${extra ? ` (${extra})` : ""}`;
  };
  return [
    `**Verification: ${s.label}** (${task.tier} / ${task.playbook})`,
    "",
    ...(s.lowRisk ? [`- Skipped: the tier's checks (${s.lowRisk})`] : []),
    ...s.passed.map((n) => line(n, "Verified")),
    ...s.failed.map((n) => line(n, "Failed")),
    ...s.missing.map((n) => line(n, "Not verified")),
    ...(s.floor ? [`- Not verified: tier too low: ${s.floor}`] : []),
    ...s.unconfigured.map((n) => `- Not verified: \`${n}\` (not configured)`),
    ...s.waived.map((n) => `- Skipped: \`${n}\` (no command; verify.allow_unconfigured)`),
    ...(s.overridden ?? []).map((o) => `- Waived by the owner: \`${o.check}\` (${o.reason})`),
    ...(s.acceptance?.length ? ["", "**Acceptance criteria**", "", ...s.acceptance.map(acceptanceLine)] : []),
  ].join("\n");
}

// One criterion as a report / status line: "Verified: 2. <text> (<note>)".
export function acceptanceLine(a: Acceptance): string {
  const label = a.result === "pass" ? "Verified" : a.result === "fail" ? "Failed" : "Not verified";
  return `- ${label}: ${a.n}. ${a.text}${a.note ? ` (${a.note})` : ""}`;
}

// Shell writes (sed -i, redirects) never fire the edit hook. A hash of `git status
// --porcelain` (saw's own .saw state excluded), kept in the session's state file, shows whether the working tree
// changed since session start. undefined: not a git repo, or git failed.
export function gitStatusHash(cwd: string): string | undefined {
  try {
    const r = spawnSync("git", ["status", "--porcelain", "--", ".", ":(exclude).saw"], { cwd, encoding: "utf8", timeout: 5000 });
    return r.status === 0 ? createHash("sha1").update(r.stdout).digest("hex") : undefined;
  } catch {
    return undefined;
  }
}

export function storedTreeHash(cwd: string, sessionId: string): string | undefined {
  try {
    const s = JSON.parse(readFileSync(sessionFile(cwd, sessionId), "utf8")) as { session_id?: string; tree?: string };
    return s.session_id === sessionId ? s.tree : undefined;
  } catch {
    return undefined;
  }
}

// Merges into the session's state file, keeping the fields sessions.ts keeps there.
export function storeTreeHash(cwd: string, sessionId: string, tree: string): void {
  let state: Record<string, unknown> = { session_id: sessionId };
  try {
    const s = JSON.parse(readFileSync(sessionFile(cwd, sessionId), "utf8")) as Record<string, unknown>;
    if (s.session_id === sessionId) state = s;
  } catch {
    // No state yet: start clean.
  }
  mkdirSync(dirname(sessionFile(cwd, sessionId)), { recursive: true });
  writeFileSync(sessionFile(cwd, sessionId), JSON.stringify({ ...state, tree }, null, 2) + "\n");
}

const TREE_CHANGED = "The working tree changed since the session started (a shell write, build output or an edit made outside the agent), but no saw task is open. ";
const UNTASKED = "Files were edited but no saw task is open, so nothing was verified. Use the router skill to classify the work, run `saw task start --tier <t> --playbook <p>` (or `saw task adhoc` for a one-off edit), then run its checks.";

// One guard or gate decision asks git the same read-only questions several times (the
// task diff for the floor, the low-risk lane and the review check). Each spawn costs
// 100-200 ms on Windows, so within withGitMemo the answers are reused. The scope is
// one decision: nothing in it changes the working tree, and the next call asks again.
let memo: Map<string, string | undefined> | undefined;
export function withGitMemo<T>(fn: () => T): T {
  if (memo) return fn();
  memo = new Map();
  try {
    return fn();
  } finally {
    memo = undefined;
  }
}

// Raw stdout (NUL-separated output must keep its edges), or undefined when git fails.
function gitRaw(cwd: string, args: string[]): string | undefined {
  const key = `${resolve(cwd)}\0${args.join("\0")}`;
  if (memo?.has(key)) return memo.get(key);
  const p = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 15000 });
  const out = p.status === 0 ? p.stdout : undefined;
  memo?.set(key, out);
  return out;
}

const git = (cwd: string, args: string[]): string | undefined => gitRaw(cwd, args)?.trim();

// A .git entry in cwd or an ancestor: cheaper than letting git fail on every gate call.
function insideRepo(cwd: string): boolean {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) return false;
  }
}

const MAX_UNTRACKED_READ = 200;

// A file's content hash: SHA-1 of the bytes up to 1 MB, size and mtime past it
// (a rewrite then reads as changed: the guard fails closed, not open).
// No stat-then-read on the path (a file-system race): readlink answers only for a
// symlink, and the rest is checked and read through one file descriptor.
function contentHash(abs: string): string {
  try {
    return `link:${readlinkSync(abs)}`;
  } catch {
    // not a symlink (or gone): fall through
  }
  let fd: number;
  try {
    fd = openSync(abs, "r");
  } catch (e) {
    // a submodule: its own commits are its own repo's business (Windows can't open a dir)
    return (e as NodeJS.ErrnoException).code === "EISDIR" || (e as NodeJS.ErrnoException).code === "EPERM" ? "dir" : "deleted";
  }
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) return "dir";
    if (st.size > 1_000_000) return `big:${st.size}:${st.mtimeMs}`;
    return createHash("sha1").update(readFileSync(fd)).digest("hex");
  } catch {
    return "deleted";
  } finally {
    closeSync(fd);
  }
}

// The repository's top folder; undefined outside git.
const repoTop = (cwd: string): string | undefined => (insideRepo(cwd) ? git(cwd, ["rev-parse", "--show-toplevel"]) : undefined);

// The working tree's changes vs HEAD when a task starts, so the floor measures only what the task adds.
function dirtyBaseline(cwd: string): Record<string, string> | undefined {
  const fp = treeFingerprint(cwd);
  const entries = Object.entries(fp ?? {}).filter(([, h]) => h !== "deleted").slice(0, 200);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

// path (from the repository's top) -> content hash ("deleted" for a removed file)
// of every change against HEAD, staged or not, plus untracked files, across the
// whole repository (git commit -a from a sub-project commits all of it); saw's own
// .saw state excluded. Staging doesn't change it, so a `git add` between saw task
// end and git commit keeps a Verified tree verified. Paths come NUL-separated (-z),
// so no file name (quotes, tabs, newlines) can dodge the comparison.
// undefined: not a git repo, or git failed.
export function treeFingerprint(cwd: string): Record<string, string> | undefined {
  const top = repoTop(cwd);
  if (!top) return undefined;
  // One status call lists changes against HEAD (staged or not; with no commit yet, the
  // whole index) and untracked files: it was three git spawns, costly on Windows.
  // Entries are "XY <path>" (no rename pairs with --no-renames); paths are from the top.
  const raw = gitRaw(top, ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
  if (raw === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const path of new Set(raw.split("\0").filter(Boolean).map((e) => e.slice(3)))) {
    if (/(^|\/)\.saw\//.test(path)) continue;
    out[path] = contentHash(join(top, path));
  }
  return out;
}

// .saw/verified-tree.json: the working tree as it was when the last task closed Verified.
const verifiedTreePath = (cwd: string): string => join(dir(cwd), "verified-tree.json");

export function recordVerifiedTree(cwd: string): void {
  const files = treeFingerprint(cwd);
  if (!files) return;
  mkdirSync(dir(cwd), { recursive: true });
  writeFileSync(verifiedTreePath(cwd), JSON.stringify({ at: new Date().toISOString(), files }, null, 2) + "\n");
}

// Changed files no Verified task covers: new since the last Verified close, or
// different from what it verified. Empty for a clean tree, or outside git; when
// git can't list the tree inside a repository, that is reported (fails closed).
export function unverifiedChanges(cwd: string): string[] {
  if (!insideRepo(cwd)) return [];
  const now = treeFingerprint(cwd);
  if (!now) return ["(git could not list the working tree)"];
  let verified: Record<string, string> = {};
  try {
    const v = JSON.parse(readFileSync(verifiedTreePath(cwd), "utf8")) as { files?: Record<string, string> };
    if (v?.files && typeof v.files === "object") verified = v.files;
  } catch {
    // No Verified task closed here yet: every change is unverified.
  }
  return Object.entries(now).filter(([path, hash]) => verified[path] !== hash).map(([path]) => path);
}

export interface Floor {
  floor: (typeof TIERS)[number];
  why: string;
}

// The least tier the work since the task started allows: standard once it passes
// routing.trivial_max_files / trivial_max_lines, critical when a changed path
// matches routing.critical_paths. Fails open (trivial) outside git or when git fails.
export function tierFloor(cwd: string, config: Table, task: Task): Floor {
  const routing = (config.routing ?? {}) as { trivial_max_files?: number; trivial_max_lines?: number; critical_paths?: string[] };
  const changed = taskDiff(cwd, task);
  if (!changed) return { floor: "trivial", why: "" };
  const files = new Set(changed.keys());
  let lines = 0;
  for (const n of changed.values()) lines += n;
  const critical = (routing.critical_paths ?? []).map((g) => new Bun.Glob(g));
  const hit = [...files].find((f) => critical.some((g) => g.match(f)));
  if (hit) return { floor: "critical", why: `${hit} matches routing.critical_paths` };
  const maxFiles = routing.trivial_max_files ?? 3;
  const maxLines = routing.trivial_max_lines ?? 60;
  if (files.size > maxFiles || lines > maxLines) return { floor: "standard", why: `${files.size} files, ${lines} lines changed; trivial allows ${maxFiles} files and ${maxLines} lines` };
  return { floor: "trivial", why: "" };
}

// The task's work: path (from the repository's top) -> lines changed since the task
// started, untracked files included, files dirty before it and unchanged since left out.
// undefined outside git or when git fails.
export function taskDiff(cwd: string, task: Task): Map<string, number> | undefined {
  const base = task.base && /^[0-9a-f]{7,64}$/.test(task.base) ? task.base : "HEAD";
  if (!insideRepo(cwd)) return undefined;
  const numstat = git(cwd, ["-c", "core.quotepath=off", "diff", "--numstat", "--no-renames", base]);
  if (numstat === undefined) return undefined;
  const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard"]);
  if (untracked === undefined) return undefined;
  const changed = new Map<string, number>();
  for (const row of numstat.split("\n").filter(Boolean)) {
    const [add, del, ...rest] = row.split("	");
    const path = rest.join("	");
    if (!path.startsWith(".saw/")) changed.set(path, (Number(add) || 0) + (Number(del) || 0));
  }
  let read = 0;
  for (const path of untracked.split("\n").filter(Boolean)) {
    if (path.startsWith(".saw/") || changed.has(path)) continue;
    let n = 1;
    // Reading is capped: past it a file still counts, its lines don't.
    if (read++ < MAX_UNTRACKED_READ) {
      try {
        // One descriptor for the size check and the read, so the file can't change between them.
        const fd = openSync(join(cwd, path), "r");
        try {
          if (fstatSync(fd).size <= 1_000_000) n = readFileSync(fd, "utf8").split("\n").length;
        } finally {
          closeSync(fd);
        }
      } catch {
        // Unreadable (a directory, a race): the file still counts.
      }
    }
    changed.set(path, n);
  }
  // Files already dirty when the task started, and unchanged since, aren't this task's work.
  const before = Object.entries(task.baseDirty ?? {}).filter(([path]) => changed.has(path));
  if (before.length) {
    const top = repoTop(cwd) ?? cwd;
    for (const [path, hash] of before) if (contentHash(join(top, path)) === hash) changed.delete(path);
  }
  return changed;
}

const tierRank = (t: string): number => (TIERS as readonly string[]).indexOf(t);

// Set when the open task's tier is below the floor.
export function belowFloor(cwd: string, config: Table, task: Task): string | undefined {
  // Nothing is above critical: skip the git calls.
  if (task.tier === "critical") return undefined;
  const f = tierFloor(cwd, config, task);
  return tierRank(task.tier) < tierRank(f.floor)
    ? `the diff needs at least ${f.floor} (${f.why}) but this task is ${task.tier}; run \`saw task retier ${f.floor}\``
    : undefined;
}

// saw task retier: keeps the task's check history; never below the floor.
export function retierTask(cwd: string, config: Table, tier: string): Task {
  if (!(TIERS as readonly string[]).includes(tier)) throw new Error(`tier must be one of ${TIERS.join(" | ")}`);
  const task = currentTask(cwd);
  if (!task) throw new Error("no open task; start one with saw task start --tier <t> --playbook <p>");
  const f = tierFloor(cwd, config, task);
  if (tierRank(tier) < tierRank(f.floor)) throw new Error(`can't lower to ${tier}: the diff needs at least ${f.floor} (${f.why})`);
  // Retiering confirms a provisional task (routing.auto = "open"), at the same tier or another.
  const { provisional: _confirmed, ...rest } = task;
  const next = { ...rest, tier };
  writeTask(cwd, next);
  return next;
}

// routing.auto = "start": the rules picked the tier and playbook; the agent may fix
// both, once per task, and never below what the diff already needs.
export function reclassifyTask(cwd: string, config: Table, tier: string, playbook: string): Task {
  if (!(PLAYBOOKS as readonly string[]).includes(playbook)) throw new Error(`playbook must be one of ${PLAYBOOKS.join(" | ")}`);
  const task = currentTask(cwd);
  if (!task) throw new Error("no open task; start one with saw task start --tier <t> --playbook <p>");
  if (task.reclassified) throw new Error("this task was already reclassified once; end it and start a new one to change it again");
  const next = { ...retierTask(cwd, config, tier), playbook, reclassified: true };
  writeTask(cwd, next);
  return next;
}

// Stop hook: returns the JSON to print, or undefined to allow the stop.
function gateOnce(
  cwd: string,
  config: Table,
  hookInput: { stop_hook_active?: boolean; transcript_path?: string; session_id?: string },
  // Filled with the status the gate computed, for writeStatusFile.
  out?: { status?: Status },
): { decision: "block"; reason: string } | undefined {
  const task = currentTask(cwd);
  if (task && typeof hookInput.transcript_path === "string") saveTranscript(cwd, task, hookInput.transcript_path);
  const features = (config.features ?? {}) as Record<string, boolean>;
  if (!features.verify_hook || hookInput.stop_hook_active) return undefined;
  if (!task) {
    // Files changed but routing never ran, so there is nothing to verify against.
    const marker = join(dir(cwd), "untasked-edits");
    if (!existsSync(marker)) {
      // No edit hook fired: a shell write shows only as a changed working tree.
      const sid = hookInput.session_id;
      if (!sid || !isSawProject(cwd)) return undefined;
      const before = storedTreeHash(cwd, sid);
      const now = before ? gitStatusHash(cwd) : undefined;
      if (!now || now === before) return undefined;
      storeTreeHash(cwd, sid, now);
      return { decision: "block", reason: TREE_CHANGED + UNTASKED };
    }
    // Block once per batch of edits; the next edit sets the marker again.
    rmSync(marker, { force: true });
    const sid = hookInput.session_id;
    const now = sid && storedTreeHash(cwd, sid) ? gitStatusHash(cwd) : undefined;
    if (sid && now) storeTreeHash(cwd, sid, now); // this change is reported: don't block it again as a shell write
    return { decision: "block", reason: UNTASKED };
  }
  const s = taskStatus(cwd, config, task);
  if (out) out.status = s;
  // Soft routing doesn't interrupt a provisional task (opened by routing.auto = "open"): its
  // status still shows in saw task status and the status file, and verify.mode = hard still holds commits.
  if (task.provisional && ((config.routing ?? {}) as { mode?: string }).mode !== "hard") return undefined;
  if (s.floor) return { decision: "block", reason: `Tier too low: ${s.floor}.` };
  if (s.label === "Verified") {
    // pr.required: a nudge, at most twice a task (protected-branch.ts prNudge).
    const owed = prNudge(cwd, config, task.started);
    return owed ? { decision: "block", reason: `${task.tier} task is Verified. ${owed}, or say why not.` } : undefined;
  }
  // Reviews past verify.max_review_rounds don't hold the session: the commit asks the owner.
  if (onlyCapped(s)) return undefined;
  // Debugging is phased in when needed: a check failing twice means guessing has stopped working.
  const repeated = repeatedFailures(cwd, task);
  const debug = repeated.length && task.playbook !== "debug"
    ? ` ${repeated.join(", ")} failed more than once: switch to the debug playbook (reproduce, hypothesise, then fix) before another attempt.`
    : "";
  if (signedMode(config)) {
    // ADR 0002: name the reviewers to run. Under auto the task end escape isn't offered:
    // the commit and push guard holds unverified work however many times Stop is blocked.
    const others = [...s.missing, ...s.failed].filter((c) => !REVIEW_CHECKS.includes(c));
    const running = runningReviewers(cwd);
    // Waiting only on reviews not yet signed whose reviewers are running: let the agent
    // stop; each one's SubagentStop signs and wakes the session. A failed review always
    // blocks: there is something to fix, whatever the running list says.
    const waitingOn = reviewersToRun(s);
    if (!others.length && !s.failed.length && waitingOn.length && waitingOn.every((a) => running.includes(a))) return undefined;
    const run = others.length ? ` Run ${others.join(", ")} with \`saw run <check>\` (or \`saw task record <check> pass|fail --note "..."\` for a judgement check such as docs).` : "";
    const escape = (config as { automation?: string }).automation === "auto" ? "" : ` If a check can't run here, report it as Not verified and run \`saw task end --reason "<why>"\`.`;
    return { decision: "block", reason: `${task.tier} task is ${s.label} (${statusProblems(s)}).${debug}${reviewerAdvice(s, running)}${run}${escape}` };
  }
  return {
    decision: "block",
    reason: `${task.tier} task is ${s.label} (${statusProblems(s)}).${debug} Run each with \`saw run <check>\`, or \`saw task record <check> pass|fail --note "..."\` for reviews. If a check can't run here, report it as Not verified and run \`saw task end --reason "<why>"\`.`,
  };
}

export const gate = (...a: Parameters<typeof gateOnce>): ReturnType<typeof gateOnce> => withGitMemo(() => gateOnce(...a));

// saw run's in-flight marker: .saw/running/<check>.json, written before the command and
// removed after it. A marker whose process is gone, or older than 6 hours, doesn't count.
const runningDir = (cwd: string): string => join(dir(cwd), "running");
export function markRunning(cwd: string, name: string): () => void {
  const file = join(runningDir(cwd), `${name.replace(/[^\w.-]/g, "_")}.json`);
  try {
    mkdirSync(runningDir(cwd), { recursive: true });
    // Signed with the saw-home key, so a marker a tool forges (any live pid) doesn't count.
    const at = new Date().toISOString();
    writeFileSync(file, JSON.stringify({ pid: process.pid, at, sig: keyedDigest(`running:${name}:${process.pid}:${at}`, true) }) + "\n");
  } catch {
    // No .saw folder to write in: the gate just won't know.
  }
  return () => rmSync(file, { force: true });
}

export function runInFlight(cwd: string, now = Date.now()): string[] {
  if (!existsSync(runningDir(cwd))) return [];
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  return readdirSync(runningDir(cwd)).filter((f) => f.endsWith(".json")).filter((f) => {
    try {
      const m = JSON.parse(readFileSync(join(runningDir(cwd), f), "utf8")) as { pid?: number; at?: string; sig?: string };
      const age = now - Date.parse(m.at ?? "");
      const signed = sameDigest(m.sig, keyedDigest(`running:${f.replace(/\.json$/, "")}:${m.pid}:${m.at}`, false));
      return signed && typeof m.pid === "number" && alive(m.pid) && age >= 0 && age < 6 * 3600 * 1000;
    } catch {
      return false;
    }
  }).map((f) => f.replace(/\.json$/, ""));
}

// The Stop hook's answer. A block that repeats an unchanged one (same task, status and
// working tree) lets the agent stop with a one-line status instead of re-sending the list,
// and a saw run still in flight lets it stop quietly. Any change blocks again; commit,
// push and PR still need Verified (the guard).
export function stopGate(
  cwd: string,
  config: Table,
  hookInput: Parameters<typeof gateOnce>[2],
  out: { status?: Status } = {},
): { decision: "block"; reason: string } | { systemMessage: string } | undefined {
  const block = gate(cwd, config, hookInput, out);
  const task = currentTask(cwd);
  const s = out.status;
  if (!block || !task || !s) return block;
  if (runInFlight(cwd).length) return undefined;
  const print = JSON.stringify([task.started, task.tier, s.label, [...s.missing].sort(), [...s.failed].sort(), s.floor ?? "", Object.entries(treeFingerprint(cwd) ?? {}).sort()]);
  const file = join(dir(cwd), "stop-block.json");
  let last: string | undefined;
  try {
    const rec = JSON.parse(readFileSync(file, "utf8")) as { print?: string; sig?: string };
    // Signed, so a forged record can't turn a block into a message.
    if (sameDigest(rec.sig, keyedDigest(`stop:${rec.print}`, false))) last = rec.print;
  } catch {
    // first block
  }
  if (last === print) return { systemMessage: `saw: ${task.tier} task is still ${s.label} (${statusProblems(s)}); nothing changed since the last stop.` };
  try {
    writeFileSync(file, JSON.stringify({ print, sig: keyedDigest(`stop:${print}`, true) }) + "\n");
  } catch {
    // unwritable: block every time, as before
  }
  return block;
}

export function repeatedFailures(cwd: string, task: Task): string[] {
  const counts = new Map<string, number>();
  const latest = checksSince(cwd, task.from);
  for (const r of checkResults(cwd, task.from)) if (r.status === "fail") counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  // Only checks still failing: one that has since passed needs no debugging.
  return [...counts].filter(([name, n]) => n >= 2 && latest.get(name)?.status === "fail").map(([name]) => name);
}

// saw next: ties the open task to the feature it builds (plan 14 WP12.4).
export function linkFeature(cwd: string, feature: string, spec: string): Task {
  const task = currentTask(cwd);
  if (!task) throw new Error("no task open");
  Object.assign(task, { feature, spec });
  writeFileSync(join(dir(cwd), "task.json"), JSON.stringify(task, null, 2) + "\n");
  return task;
}
