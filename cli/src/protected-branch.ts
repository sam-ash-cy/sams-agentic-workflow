// branch.protected: work lands on the default branch and release branches only through a
// PR. saw guard denies a commit, merge, cherry-pick or rebase on a protected branch and a
// push whose destination is one (git push, HEAD:release/x, a:main, --all). The owner
// lets one through with `saw branch allow <branch>` (approved in Claude Code's prompt), or
// loosens the list in the global or local layer; a committed workflow.toml may only add.
// pr.required: commits on an unprotected branch that no PR covers are a nudge at Stop and
// a line in saw task status, capped so they never hold the session.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { branchSettings, currentBranch, git, SAFE_REF, type Gh, type Git } from "./branch";
import type { Table } from "./defaults";
import { ownerTerminal, type OwnerContext } from "./signed-review";
import { keyedDigest, sameDigest } from "./signing-key";

// The placeholder for the repo's default branch (branch.base, detected when "auto").
export const DEFAULT_BRANCH = "<default>";
type Verdict = { decision: "deny" | "ask"; reason: string } | undefined;

const globRe = (p: string): RegExp => new RegExp(`^${p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\0/g, ".*")}$`);

export function protectedPatterns(config: Table, cwd: string): string[] {
  const list = ((config.branch ?? {}) as { protected?: unknown }).protected;
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === "string" && !!x).map((x) => (x === DEFAULT_BRANCH || x === "<default branch>" ? branchSettings(config, cwd).base : x));
}

export const isProtected = (patterns: string[], branch: string): boolean => patterns.some((p) => globRe(p).test(branch));

// git's subcommand and arguments in one shell command, quotes dropped.
function gitWords(segment: string): { sub?: string; args: string[] } {
  const w = segment.trim().split(/\s+/).map((x) => x.replace(/["']/g, ""));
  const at = w.findIndex((x) => /(^|[\\/])git(\.exe)?$/i.test(x));
  if (at < 0) return { args: [] };
  let i = at + 1;
  while (w[i]?.startsWith("-")) i += w[i] === "-C" || w[i] === "-c" ? 2 : 1;
  return { sub: w[i], args: w.slice(i + 1).filter((a) => !/^\d*(>>?|<|&>)/.test(a)) };
}

function isBranch(name: string, cwd: string, run: Git): boolean {
  if (!SAFE_REF.test(name)) return false;
  if (run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], cwd).ok) return true;
  const remote = run(["for-each-ref", "--format=%(refname)", `refs/remotes/*/${name}`], cwd);
  return remote.ok && !!remote.out.trim();
}

const LANDS_ON_CURRENT = ["commit", "merge", "cherry-pick", "rebase", "revert", "am"];
const NOT_LANDING = /^--(abort|quit|skip|show-current-patch|edit-todo)$/;
// Push options that take a value as the next word.
const PUSH_VALUE = /^(-o|--push-option|--repo|--receive-pack|--exec)$/;

// Where each git call on the line lands: the branch it changes, in order. A switch earlier
// on the line moves the current branch for what follows.
export function landings(command: string, cwd: string, current: (cwd: string) => string = currentBranch, run: Git = git): { what: string; branch: string }[] {
  let here: string | undefined;
  const cur = (): string => (here ??= current(cwd));
  const out: { what: string; branch: string }[] = [];
  for (const segment of command.split(/\s*(?:&&|\|\||;|\||&|\n|\$\(|`)\s*/)) {
    const { sub, args } = gitWords(segment);
    if (!sub) continue;
    const positional = args.filter((a) => !a.startsWith("-"));
    if (sub === "switch" || sub === "checkout") {
      const flag = args.findIndex((a) => /^(-c|-C|-b|-B|--create|--force-create|--orphan)$/.test(a));
      // `git checkout <path>`, `git checkout . `, `git checkout HEAD <path>` restore files
      // and stay on the branch: only a lone ref-like word moves it.
      const pathy = (p: string | undefined): boolean => !p || p === "HEAD" || /^\.\.?([\\/]|$)|^:|[*?\\]/.test(p);
      let to = flag >= 0 ? args[flag + 1] : args.includes("--") || (sub === "checkout" && (positional.length > 1 || pathy(positional[0]))) ? undefined : positional[0];
      // A lone `git checkout README.md` is a path too: only a word git knows as a branch
      // (local, or remote-tracking that checkout would create) moves it. Unknown stays put,
      // so a protected branch is still judged.
      if (to && to !== "-" && sub === "checkout" && flag < 0 && !isBranch(to, cwd, run)) to = undefined;
      if (to && to !== "-") here = to;
      continue;
    }
    if (LANDS_ON_CURRENT.includes(sub)) {
      if (args.some((a) => NOT_LANDING.test(a))) continue;
      // git rebase <upstream> <branch> rebases <branch>.
      const branch = sub === "rebase" && positional.length >= 2 ? positional[1]! : cur();
      if (branch) out.push({ what: sub, branch });
      continue;
    }
    if (sub !== "push") continue;
    const refs: string[] = [];
    let remoteSeen = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (PUSH_VALUE.test(a)) {
        i++;
        continue;
      }
      if (a.startsWith("-")) continue;
      if (!remoteSeen) remoteSeen = true;
      else refs.push(a);
    }
    if (args.some((a) => /^--(all|branches|mirror)$/.test(a))) {
      out.push({ what: "push --all", branch: "*" });
      continue;
    }
    const deleting = args.some((a) => a === "--delete" || a === "-d");
    if (!refs.length) {
      if (!args.some((a) => a === "--tags")) out.push({ what: "push", branch: cur() });
      continue;
    }
    for (const r of refs) {
      const dst = (deleting ? r : r.replace(/^\+/, "").split(":").at(-1)!).replace(/^refs\/heads\//, "");
      if (dst.startsWith("refs/tags/")) continue;
      out.push({ what: deleting || r.startsWith(":") ? "push --delete" : "push", branch: dst === "HEAD" ? cur() : dst });
    }
  }
  return out;
}

// The allow-once record: one protected branch, one repo, used up by the guard.
const allowPath = (): string => join(process.env.SAW_HOME ?? join(homedir(), ".saw"), "branch-allow.json");
const TTL_MS = 15 * 60 * 1000;
const payload = (branch: string, repo: string, at: string): string => JSON.stringify(["branch-allow", branch, repo, at]);
const repoOf = (cwd: string, run: Git): string => {
  const r = run(["rev-parse", "--show-toplevel"], cwd);
  return resolvePath(r.ok && r.out ? r.out.split("\n")[0]!.trim() : cwd).toLowerCase();
};

export function allowBranch(cwd: string, branch: string, ctx: OwnerContext, run: Git = git): void {
  const notOwner = ownerTerminal(ctx, `let one commit or push through to a protected branch (saw branch allow ${branch})`);
  if (notOwner) throw new Error(notOwner);
  if (!SAFE_REF.test(branch)) throw new Error("usage: saw branch allow <branch> (a branch name)");
  const at = new Date().toISOString();
  const repo = repoOf(cwd, run);
  mkdirSync(dirname(allowPath()), { recursive: true });
  writeFileSync(allowPath(), JSON.stringify({ branch, repo, at, sig: keyedDigest(payload(branch, repo, at), true)! }) + "\n", { mode: 0o600 });
}

function takeAllow(cwd: string, branch: string, run: Git, now = Date.now()): boolean {
  if (!existsSync(allowPath())) return false;
  try {
    const a = JSON.parse(readFileSync(allowPath(), "utf8")) as { branch?: string; repo?: string; at?: string; sig?: string };
    if (typeof a.branch !== "string" || typeof a.repo !== "string" || typeof a.at !== "string" || typeof a.sig !== "string") return false;
    if (!sameDigest(a.sig, keyedDigest(payload(a.branch, a.repo, a.at), false))) return false;
    const age = now - Date.parse(a.at);
    if (!(age >= 0 && age <= TTL_MS) || a.branch !== branch || a.repo !== repoOf(cwd, run)) return false;
    rmSync(allowPath(), { force: true });
    return true;
  } catch {
    return false;
  }
}

export function protectedBranchGuard(config: Table, command: string, cwd: string, current: (cwd: string) => string = currentBranch, run: Git = git): Verdict {
  const patterns = protectedPatterns(config, cwd);
  if (!patterns.length || !/\bgit\b/.test(command)) return undefined;
  // One allow covers every landing on its branch in this command (git commit && git push).
  const allowed = new Set<string>();
  for (const l of landings(command, cwd, current, run)) {
    const hit = l.branch === "*" ? patterns.join(", ") : isProtected(patterns, l.branch) ? l.branch : undefined;
    if (!hit || allowed.has(l.branch)) continue;
    if (l.branch !== "*" && takeAllow(cwd, l.branch, run)) {
      allowed.add(l.branch);
      continue;
    }
    return {
      decision: "deny",
      reason: `branch.protected: ${l.what} lands on ${hit}, a protected branch; changes reach it only through a PR. Cut a <type>/<kebab> branch (git switch -c feat/<kebab>), push it and open a PR. override: saw branch allow ${l.branch === "*" ? "<branch>" : l.branch} lets one through (you approve it), or branch.protected in ~/.saw/config.toml or workflow.local.toml (a committed workflow.toml can only add to it)`,
    };
  }
  return undefined;
}

// pr.required: the commits on this branch that no PR covers, as one line, or undefined.
const ghRun: Gh = (args, cwd) => {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: 10000 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};

export function prOwed(cwd: string, config: Table, run: Git = git, gh: Gh = ghRun): string | undefined {
  const pr = (config.pr ?? {}) as { required?: boolean; mode?: string };
  if (pr.required !== true) return undefined;
  const branch = currentBranch(cwd, run);
  if (!branch || isProtected(protectedPatterns(config, cwd), branch)) return undefined;
  // No remote: there is nowhere to open a PR.
  const remotes = run(["remote"], cwd);
  if (!remotes.ok || !remotes.out) return undefined;
  const base = branchSettings(config, cwd).base;
  const count = [`origin/${base}..HEAD`, `${base}..HEAD`].map((r) => run(["rev-list", "--count", r], cwd)).find((r) => r.ok && /^\d+$/.test(r.out));
  const n = Number(count?.out ?? 0);
  if (!n) return undefined;
  const list = gh(["pr", "list", "--head", branch, "--state", "all", "--json", "number", "--limit", "1"], cwd);
  if (list.ok) {
    try {
      if ((JSON.parse(list.out) as unknown[]).length) return undefined;
    } catch {
      // unreadable: treat as no PR
    }
  }
  return `${n} commit${n === 1 ? "" : "s"} on ${branch} that no PR covers: open a PR (pr.mode = ${pr.mode ?? "draft"})`;
}

// The Stop nudge, at most twice per task and once per HEAD, so it never holds the session.
const NUDGE_CAP = 2;
export function prNudge(cwd: string, config: Table, taskStarted: string, run: Git = git, gh: Gh = ghRun): string | undefined {
  const owed = prOwed(cwd, config, run, gh);
  if (!owed) return undefined;
  const head = run(["rev-parse", "HEAD"], cwd).out;
  const file = join(cwd, ".saw", "pr-nudge.json");
  let seen: { task?: string; heads?: string[] } = {};
  try {
    seen = JSON.parse(readFileSync(file, "utf8")) as typeof seen;
  } catch {
    // first nudge
  }
  const heads = seen.task === taskStarted ? seen.heads ?? [] : [];
  if (heads.includes(head) || heads.length >= NUDGE_CAP) return undefined;
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(file, JSON.stringify({ task: taskStarted, heads: [...heads, head] }) + "\n");
  return owed;
}
