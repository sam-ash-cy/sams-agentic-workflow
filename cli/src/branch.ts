// features.branch_guard: work never happens on the base branch. saw task start
// branches (or opens a worktree) off [branch].base when the session is still on
// it, renames a branch a tool named, and saw guard denies commits on the base,
// and edits during a non-trivial task.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Table } from "./defaults";

// The default branch.types: Conventional Branch v1.1 plus hotfix, plan and release.
export const BRANCH_TYPES = ["feat", "fix", "hotfix", "plan", "docs", "refactor", "test", "chore", "ci", "perf", "build", "revert", "release"] as const;
// <type>/<description>: lowercase letters and digits, single hyphens or dots between them.
const DESCRIPTION = "[a-z0-9]+([.-][a-z0-9]+)*";
export const GOOD_BRANCH = new RegExp(`^(${BRANCH_TYPES.join("|")})/${DESCRIPTION}$`);

// The configured branch.types (each a lowercase word; anything else is dropped).
export function branchTypes(config: Table): string[] {
  const t = ((config.branch ?? {}) as { types?: unknown }).types;
  const list = Array.isArray(t) ? t.filter((x): x is string => typeof x === "string" && /^[a-z]+$/.test(x)) : [];
  return list.length ? list : [...BRANCH_TYPES];
}

export const branchPattern = (config: Table): RegExp => new RegExp(`^(${branchTypes(config).join("|")})/${DESCRIPTION}$`);
// Names a tool picked (Claude Code, the desktop app's worktrees).
export const AUTO_BRANCH = /^(claude\/|worktree-)/;
// A branch name safe to hand git: never an option (a committed workflow.toml
// could set branch.base = "--upload-pack=<cmd>"), never a range.
export const SAFE_REF = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export interface BranchSettings {
  enabled: boolean;
  base: string;
  mode: "branch" | "worktree" | "auto";
}

export function branchSettings(config: Table, cwd = process.cwd()): BranchSettings {
  const features = (config.features ?? {}) as Record<string, boolean>;
  const b = (config.branch ?? {}) as { base?: string; mode?: BranchSettings["mode"] };
  const base = b.base === "auto" ? resolvedBase(cwd) : b.base || "main";
  return { enabled: !!features.branch_guard, base, mode: b.mode ?? "auto" };
}

export type Gh = (args: string[], cwd: string) => { ok: boolean; out: string };
const ghRun: Gh = (args, cwd) => {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: 10000 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};

// branch.base = "auto": the repo's default branch on GitHub, else origin/HEAD, else
// a local main, else master, else "main". Only a safe ref name is ever returned.
export function detectBase(cwd: string, run: Git = git, gh: Gh = ghRun): string {
  const safe = (s: string | undefined): string | undefined => (s && SAFE_REF.test(s) ? s : undefined);
  // gh can only name a default branch for a repo with a remote. Without one, skip it:
  // a gh start (and its own git calls) is the slowest step here, worst on Windows.
  const remotes = run(["remote"], cwd);
  const fromGh = remotes.ok && remotes.out ? gh(["repo", "view", "--json", "defaultBranchRef"], cwd) : { ok: false, out: "" };
  if (fromGh.ok) {
    try {
      const name = safe((JSON.parse(fromGh.out) as { defaultBranchRef?: { name?: string } }).defaultBranchRef?.name);
      if (name) return name;
    } catch {
      // not JSON: fall through
    }
  }
  const head = run(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], cwd);
  const fromHead = head.ok ? safe(head.out.replace(/^origin\//, "")) : undefined;
  if (fromHead) return fromHead;
  for (const name of ["main", "master"]) if (run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], cwd).ok) return name;
  return "main";
}

// detectBase, cached a day in .saw/base.json (when the project has a .saw folder),
// so the guard doesn't ask GitHub on every call.
const DAY = 24 * 60 * 60 * 1000;
export function resolvedBase(cwd: string, run: Git = git, gh: Gh = ghRun): string {
  const file = join(cwd, ".saw", "base.json");
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as { base?: string; at?: number };
    if (c.base && SAFE_REF.test(c.base) && Date.now() - (c.at ?? 0) < DAY) return c.base;
  } catch {
    // no cache yet
  }
  const base = detectBase(cwd, run, gh);
  if (existsSync(join(cwd, ".saw"))) {
    try {
      writeFileSync(file, JSON.stringify({ base, at: Date.now() }) + "\n");
    } catch {
      // read-only checkout: detect again next time
    }
  }
  return base;
}

// git's options that take a value, so the next word isn't read as a branch name.
const SWITCH_CREATE = /^(-c|-C|--create|--force-create|-b|-B|--orphan)$/;

// branch.enforce_names: a new branch (switch -c, checkout -b, branch <name>, branch -m,
// worktree add -b), a push destination and the branch a commit lands on must match
// branch.types (plan 15: folded from the guardrail-hook mod, so an auto-generated name
// such as claude/nice-hodgkin-31b3aa or worktree-x is renamed before the first commit).
// Shell redirections (2>&1, >out.log, 2> err.log, <in) aren't git arguments: drop them,
// and the file word after a bare operator, so they're never read as a branch name.
function dropRedirects(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (/^\d*(?:>>?|<|&>)$/.test(w)) i++;
    else if (!/^\d*(?:>>?|<|&>)/.test(w)) out.push(w);
  }
  return out;
}

export function branchNameGuard(config: Table, command: string, cwd: string, current: (cwd: string) => string = currentBranch): { decision: "deny"; reason: string } | undefined {
  if (!((config.branch ?? {}) as { enforce_names?: boolean }).enforce_names) return undefined;
  const pattern = branchPattern(config);
  // The default branch is exempt from the naming rule: an empty repo must be able to
  // create its first main, and pushing <sha>:main is a normal release step. Committing
  // on it stays blocked by features.branch_guard.
  const base = ((config.branch ?? {}) as { base?: string }).base;
  const defaults = new Set(["main", "master", ...(base && base !== "auto" ? [base] : [])]);
  const re = { test: (name: string): boolean => defaults.has(name) || pattern.test(name) };
  const bad = (name: string): { decision: "deny"; reason: string } => ({
    decision: "deny",
    reason: `branch "${name}" doesn't follow <type>/<description> (types: ${branchTypes(config).join(", ")}; lowercase, digits, hyphens and dots), e.g. feat/${name.replace(/^[^/]*\//, "").toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "my-change"}`,
  });
  const suggestion = (name: string): string => `feat/${name.replace(/^[^/]*\//, "").toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "my-change"}`;
  const badCurrent = (name: string): { decision: "deny"; reason: string } => ({
    decision: "deny",
    reason: `this checkout is on branch "${name}", which doesn't follow <type>/<description> (types: ${branchTypes(config).join(", ")}). Rename it before committing or pushing: git branch -m ${suggestion(name)}`,
  });
  for (const segment of command.split(/\s*(?:&&|\|\||;|\||\n)\s*/)) {
    const words = dropRedirects(segment.trim().replace(/^["']|["']$/g, "").split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "")));
    const at = words.indexOf("git");
    if (at < 0) continue;
    // Drop git's global options (-C dir, -c k=v).
    let i = at + 1;
    while (words[i]?.startsWith("-")) i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
    const sub = words[i];
    const args = words.slice(i + 1);
    let created: string | undefined;
    if (sub === "switch" || sub === "checkout") {
      const flag = args.findIndex((a) => SWITCH_CREATE.test(a));
      if (flag >= 0) created = args[flag + 1];
    } else if (sub === "worktree" && args[0] === "add") {
      const flag = args.findIndex((a) => a === "-b" || a === "-B");
      if (flag >= 0) created = args[flag + 1];
    } else if (sub === "branch") {
      const flag = args.findIndex((a) => a === "-m" || a === "-M" || a === "--move");
      if (flag >= 0) created = args.filter((a) => !a.startsWith("-")).at(-1);
      else if (!args.some((a) => a.startsWith("-"))) created = args[0];
    } else if (sub === "push") {
      if (args.some((a) => a === "--tags" || a === "--delete" || a === "-d")) continue;
      const positional = args.filter((a) => !a.startsWith("-"));
      // ":name" deletes a remote branch: no name is created (autonomy asks for it).
      const refspecs = positional.slice(1).filter((r) => !r.startsWith(":"));
      if (positional.length > 1 && !refspecs.length) continue;
      const dests = refspecs.length ? refspecs.map((r) => r.replace(/^\+/, "").split(":").at(-1)!) : ["HEAD"];
      for (const d of dests) {
        if (d.startsWith("refs/tags/") || /^v?\d+(\.\d+)*$/.test(d)) continue;
        const name = d === "HEAD" ? current(cwd) : d.replace(/^refs\/heads\//, "");
        if (name && !re.test(name)) return d === "HEAD" ? badCurrent(name) : bad(name);
      }
      continue;
    } else if (sub === "commit") {
      const name = current(cwd);
      if (name && !re.test(name)) return badCurrent(name);
      continue;
    }
    if (created && !re.test(created)) return bad(created);
  }
  return undefined;
}

// branch.enforce_names also denies AI attribution in a commit message (guardrail-hook).
// Checked on the command as written: the quoted message is exactly where it sits.
const ATTRIBUTION = /co-authored-by:\s*claude|generated with \[?claude|\u{1F916}\s*generated/iu;
export function attributionGuard(config: Table, command: string): { decision: "deny"; reason: string } | undefined {
  if (!((config.branch ?? {}) as { enforce_names?: boolean }).enforce_names) return undefined;
  if (!/\bgit\b[^;&|\n]*\bcommit\b/.test(command) || !ATTRIBUTION.test(command)) return undefined;
  return { decision: "deny", reason: "the commit message carries AI attribution (a Co-Authored-By: Claude trailer or a Generated with Claude line); drop it and commit again. override: branch.enforce_names (~/.saw/config.toml or workflow.local.toml)" };
}

// The branch still needs leaving: the base itself, or one a tool named.
// Force in any spelling: --force*, --mirror, or an f inside a short-flag cluster (-fu).
const FORCE = (a: string): boolean => /^--(force|mirror)/.test(a) || /^-[A-Za-z0-9]*f[A-Za-z0-9]*$/.test(a);
// Pushes that send more than the named branch, or delete: --all, --branches, --prune, --tags, -d.
const WIDE = (a: string): boolean => /^--(all|branches|prune|tags|delete|follow-tags)\b/.test(a) || /^-[A-Za-z0-9]*d[A-Za-z0-9]*$/.test(a);
// git by any spelling: git, \git, /usr/bin/git, git.exe, "C:\...\git.exe".
const IS_GIT = (w: string): boolean => /(^|[\\/])git(\.exe)?$/i.test(w);

// git's subcommand and its arguments, past global options (-C dir, -c k=v, --git-dir=...).
function gitCall(segment: string): { sub?: string; args: string[]; globals: string[]; env: string[] } {
  const words = segment.trim().split(/\s+/).map((w) => w.replace(/["'\\]/g, ""));
  const at = words.findIndex(IS_GIT);
  if (at < 0) return { args: [], globals: [], env: [] };
  // Assignments before git (GIT_DIR=..., GIT_CONFIG_COUNT=...), and env/command wrappers.
  const env = words.slice(0, at).filter((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const globals: string[] = [];
  let i = at + 1;
  while (words[i]?.startsWith("-")) {
    globals.push(words[i]!);
    i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
  }
  return { sub: words[i], args: words.slice(i + 1), globals, env };
}
// Options that change which repo, branch or config git acts on: a command using them can't be judged from cwd.
const RETARGETS = (g: string): boolean => /^(-C|-c|--git-dir|--work-tree|--config-env|--namespace|--exec-path)/.test(g);

// autonomy.actions.commit|push = "allow" (automation = auto): only to a convention-named
// branch that isn't the base, and never force. Otherwise the user is asked (force: denied).
export function autoActionGuard(config: Table, action: string, command: string, cwd: string, current: (cwd: string) => string = currentBranch): { decision: "deny" | "ask"; reason: string } | undefined {
  if (action !== "commit" && action !== "push") return undefined;
  const base = branchSettings(config, cwd).base;
  const re = branchPattern(config);
  const check = (name: string, what: string): { decision: "ask"; reason: string } | undefined =>
    name === base ? { decision: "ask", reason: `autonomy: ${what} on the base branch ${base} needs your approval` }
      : !re.test(name) ? { decision: "ask", reason: `autonomy: ${what} on "${name}", which doesn't follow <type>/<description>, needs your approval` }
        : undefined;
  const segments = command.split(/\s*(?:&&|\|\||;|\||&|\n|\$\(|`)\s*/);
  // The branch is read before the command runs: a command that also changes branch or
  // directory can't be judged, so it asks.
  if (segments.some((s) => {
    const g = gitCall(s);
    return /^\s*(pushd|cd|export|env)\b/.test(s) || ["switch", "checkout", "worktree", "branch", "config"].includes(g.sub ?? "") || g.globals.some(RETARGETS) || g.env.some((e) => /^GIT_/.test(e));
  })) {
    return { decision: "ask", reason: `autonomy: this ${action} runs after a branch or directory change, so it needs your approval` };
  }
  if (action === "commit") return check(current(cwd), "committing");
  let parsed = false;
  for (const segment of segments) {
    const { sub, args } = gitCall(segment);
    if (sub !== "push") continue;
    parsed = true;
    const positional = args.filter((a) => !a.startsWith("-"));
    if (args.some(FORCE) || positional.slice(1).some((r) => r.startsWith("+"))) {
      return { decision: "deny", reason: "autonomy: push is allowed only without force; ask the user to force-push themselves" };
    }
    const refspecs = positional.slice(1);
    if (args.some(WIDE) || refspecs.some((r) => r.startsWith(":") || r.includes("*"))) {
      return { decision: "ask", reason: "autonomy: pushing tags, every branch, or deleting a remote branch needs your approval" };
    }
    const dests = refspecs.length ? refspecs.map((r) => r.split(":").at(-1)!.replace(/^refs\/heads\//, "")) : ["HEAD"];
    for (const d of dests) {
      const v = check(d === "HEAD" ? current(cwd) : d, "pushing");
      if (v) return v;
    }
  }
  // The guard saw a push this parser couldn't find (an alias, a wrapper, an odd spelling): ask.
  if (!parsed) return { decision: "ask", reason: "autonomy: saw couldn't read this push, so it needs your approval" };
  return undefined;
}

export const onBase = (branch: string, base: string): boolean => branch === base || AUTO_BRANCH.test(branch);

export type Git = (args: string[], cwd: string) => { ok: boolean; out: string };
export const git: Git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

export function currentBranch(cwd: string, run: Git = git): string {
  const r = run(["branch", "--show-current"], cwd);
  return r.ok ? r.out : "";
}

// D31 (branch.fast_forward): fetch, then fast-forward the current branch to its
// upstream when the tree is clean. A dirty or diverged branch is left as it is, with
// the one question to ask. Never rebases or resets. No upstream or no remote: nothing.
export const fastForwardOn = (config: Table): boolean => ((config.branch ?? {}) as { fast_forward?: boolean }).fast_forward === true;

export function fastForward(cwd: string, run: Git = git): { moved?: number; problem?: string } {
  if (!run(["remote"], cwd).out) return {};
  run(["fetch", "--quiet"], cwd);
  const upstream = run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], cwd);
  if (!upstream.ok || !SAFE_REF.test(upstream.out)) return {};
  const counts = run(["rev-list", "--left-right", "--count", `HEAD...${upstream.out}`], cwd);
  const [ahead, behind] = counts.ok ? counts.out.split(/\s+/).map(Number) : [0, 0];
  if (!behind) return {};
  if (ahead) return { problem: `${currentBranch(cwd, run) || "HEAD"} has diverged from ${upstream.out} (${ahead} ahead, ${behind} behind): merge or rebase it yourself?` };
  if (run(["status", "--porcelain", "--untracked-files=no"], cwd).out) return { problem: `${upstream.out} is ${behind} commit(s) ahead, but the tree has uncommitted changes: commit or stash them, then fast-forward?` };
  const r = run(["merge", "--ff-only", "--quiet", upstream.out], cwd);
  return r.ok ? { moved: behind } : { problem: `could not fast-forward to ${upstream.out}: ${r.out}` };
}

export interface BranchPlan {
  action: "none" | "branch" | "worktree" | "rename";
  name?: string;
  from?: string;
  path?: string;
  reason?: string;
}

// What saw task start should do. `wanted` is the --branch value, if given.
export function planBranch(s: BranchSettings, tier: string, current: string, wanted: string | undefined, worktrees: boolean, cwd: string): BranchPlan {
  if (!s.enabled || tier === "trivial" || !current || !onBase(current, s.base)) return { action: "none" };
  if (!wanted) return { action: "none", reason: `on ${current}: pass --branch <type>/<kebab-description> to ${current === s.base ? `branch off ${s.base}` : "rename it"}` };
  if (!GOOD_BRANCH.test(wanted)) return { action: "none", reason: `--branch "${wanted}" does not follow <type>/<kebab-description>` };
  // A tool-named branch may already hold the work: rename it, don't leave it behind.
  if (current !== s.base) return { action: "rename", name: wanted, from: current };
  const big = tier === "complex" || tier === "critical";
  const worktree = worktrees && (s.mode === "worktree" || (s.mode === "auto" && big));
  if (!worktree) return { action: "branch", name: wanted };
  return { action: "worktree", name: wanted, path: join(dirname(cwd), `${basename(cwd)}-${wanted.split("/")[1]}`) };
}

// Runs the plan off origin/<base> when the remote has it, else the local base.
export function applyBranch(plan: BranchPlan, s: BranchSettings, cwd: string, run: Git = git): { ok: boolean; message: string } {
  if (plan.action === "none" || !plan.name) return { ok: true, message: plan.reason ?? "" };
  if (plan.action === "rename") {
    const r = run(["branch", "-m", plan.name], cwd);
    return r.ok ? { ok: true, message: `renamed ${plan.from} to ${plan.name}` } : { ok: false, message: `could not rename ${plan.from} to ${plan.name}: ${r.out}` };
  }
  if (!SAFE_REF.test(s.base)) return { ok: false, message: `branch.base "${s.base}" is not a branch name; nothing run` };
  run(["fetch", "--quiet", "origin", s.base], cwd);
  const from = run(["rev-parse", "--verify", "--quiet", `origin/${s.base}`], cwd).ok ? `origin/${s.base}` : s.base;
  const args = plan.action === "branch"
    ? ["switch", "-c", plan.name, "--no-track", from]
    : ["worktree", "add", "-b", plan.name, plan.path as string, from];
  const r = run(args, cwd);
  if (!r.ok) return { ok: false, message: `could not ${plan.action === "branch" ? "create branch" : "add worktree"} ${plan.name}: ${r.out}` };
  return { ok: true, message: plan.action === "branch" ? `branched ${plan.name} off ${from}` : `worktree ${plan.path} on ${plan.name} off ${from}: continue the task there` };
}

// A task opened in a worktree leaves a pointer here, so the guard keeps edits
// off the base checkout until that task ends (its task.json goes away).
const pointer = (cwd: string): string => join(cwd, ".saw", "worktree.json");

export function markWorktreeTask(cwd: string, path: string, name: string): void {
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(pointer(cwd), JSON.stringify({ path, name }) + "\n");
}

export function worktreeTask(cwd: string): { path: string; name: string } | undefined {
  try {
    const p = JSON.parse(readFileSync(pointer(cwd), "utf8")) as { path?: string; name?: string };
    return p.path && p.name && existsSync(join(p.path, ".saw", "task.json")) ? { path: p.path, name: p.name } : undefined;
  } catch {
    return undefined;
  }
}
