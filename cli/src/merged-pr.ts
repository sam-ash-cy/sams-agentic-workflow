// pr.after_merge: new work never lands on a branch whose PR was already merged or closed.
// saw guard looks up the branch's PR (gh pr view, cached in .saw/ for 5 minutes and looked
// up afresh after a push) before a git commit or push, and asks (or denies) when it is
// MERGED or CLOSED. `saw branch fresh <type>/<desc>` moves the work to a new branch from the
// updated base. SessionStart and UserPromptSubmit say it once per session, and point a
// stacked PR whose base merged at a retarget. Without gh, or offline, the check is skipped
// with a note: it never blocks.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branchPattern, branchSettings, currentBranch, git, SAFE_REF, type Git } from "./branch";
import type { Table } from "./defaults";
import { isProtected, landings, protectedPatterns } from "./protected-branch";

type Verdict = { decision: "deny" | "ask"; reason: string } | undefined;
export const AFTER_MERGE_MODES = ["ask", "deny", "off"] as const;
export type PrInfo = { number: number; state: string; base: string; head: string };
export type Lookup = { kind: "pr"; pr: PrInfo } | { kind: "none" } | { kind: "unavailable"; why: string };
// gh, with enough of the failure to tell "no PR" from "no gh" and "offline".
export type GhCall = (args: string[], cwd: string) => { ok: boolean; out: string; err?: string; missing?: boolean };
export const ghCall: GhCall = (args, cwd) => {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: 10000 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim(), missing: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" };
};

const TTL_MS = 5 * 60 * 1000;
export const afterMergeMode = (config: Table): string => {
  const m = ((config.pr ?? {}) as { after_merge?: unknown }).after_merge;
  return typeof m === "string" && (AFTER_MERGE_MODES as readonly string[]).includes(m) ? m : "ask";
};

// The repo's .saw/ folder, when there is one to keep the cache in.
function sawDir(cwd: string, run: Git): string | undefined {
  const top = run(["rev-parse", "--show-toplevel"], cwd);
  const dir = join(top.ok && top.out ? top.out.split("\n")[0]!.trim() : cwd, ".saw");
  return existsSync(dir) ? dir : undefined;
}

type Cache = Record<string, { at: number; result: Lookup }>;
const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
};

function ask(cwd: string, branch: string, gh: GhCall): Lookup {
  const r = gh(["pr", "view", branch, "--json", "number,state,baseRefName,headRefOid"], cwd);
  if (r.missing) return { kind: "unavailable", why: "gh is not installed" };
  if (!r.ok) return /no (pull requests|open pull requests) found/i.test(`${r.err ?? ""} ${r.out}`) ? { kind: "none" } : { kind: "unavailable", why: "gh could not reach GitHub (offline or not signed in)" };
  try {
    const p = JSON.parse(r.out) as { number?: number; state?: string; baseRefName?: string; headRefOid?: string };
    if (typeof p.number !== "number" || typeof p.state !== "string") return { kind: "none" };
    return { kind: "pr", pr: { number: p.number, state: p.state.toUpperCase(), base: p.baseRefName ?? "", head: p.headRefOid ?? "" } };
  } catch {
    return { kind: "unavailable", why: "gh gave an unreadable answer" };
  }
}

// The branch's PR, from the 5-minute cache or gh. No remote: nothing to look up.
export function prLookup(cwd: string, branch: string, gh: GhCall = ghCall, run: Git = git, now = Date.now()): Lookup {
  const remotes = run(["remote"], cwd);
  if (!remotes.ok || !remotes.out) return { kind: "none" };
  const dir = sawDir(cwd, run);
  const file = dir && join(dir, "pr-state.json");
  const cache = file ? readJson<Cache>(file, {}) : {};
  const hit = cache[branch];
  if (hit && now - hit.at >= 0 && now - hit.at < TTL_MS) return hit.result;
  const result = ask(cwd, branch, gh);
  if (file) writeFileSync(file, JSON.stringify({ ...cache, [branch]: { at: now, result } }) + "\n");
  return result;
}

// After a push the PR moves: drop the cached state so the next lookup asks gh.
export function forgetPr(cwd: string, branches: string[], run: Git = git): void {
  const dir = sawDir(cwd, run);
  if (!dir || !existsSync(join(dir, "pr-state.json"))) return;
  const cache = readJson<Cache>(join(dir, "pr-state.json"), {});
  for (const b of branches) delete cache[b];
  writeFileSync(join(dir, "pr-state.json"), JSON.stringify(cache) + "\n");
}

const gone = (state: string): string | undefined => (state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : undefined);

export function mergedPrGuard(config: Table, command: string, cwd: string, current: (cwd: string) => string = currentBranch, gh: GhCall = ghCall, run: Git = git, now = Date.now()): Verdict {
  const mode = afterMergeMode(config);
  if (mode === "off" || !/\bgit\b/.test(command)) return undefined;
  const hits = landings(command, cwd, current, run).filter((l) => l.what === "commit" || l.what === "push");
  if (!hits.length) return undefined;
  const patterns = protectedPatterns(config, cwd);
  const branches = hits.map((l) => l.branch).filter((b) => b && b !== "*" && SAFE_REF.test(b) && !isProtected(patterns, b));
  for (const branch of branches) {
    const r = prLookup(cwd, branch, gh, run, now);
    const how = r.kind === "pr" ? gone(r.pr.state) : undefined;
    if (r.kind !== "pr" || !how) continue;
    return {
      decision: mode === "deny" ? "deny" : "ask",
      reason: `pr.after_merge: PR #${r.pr.number} for ${branch} was ${how}; new commits here never reach it. Start a new branch from the updated base and open a new PR: saw branch fresh <type>/<kebab> carries this work across. override: pr.after_merge = off in ~/.saw/config.toml or workflow.local.toml`,
    };
  }
  if (hits.some((l) => l.what === "push")) forgetPr(cwd, branches, run);
  return undefined;
}

// The one-line note for SessionStart and UserPromptSubmit: each fact once per session.
export function mergedPrNote(cwd: string, config: Table, session: string | undefined, gh: GhCall = ghCall, run: Git = git, now = Date.now()): string | undefined {
  if (afterMergeMode(config) === "off") return undefined;
  const branch = currentBranch(cwd, run);
  if (!branch || !SAFE_REF.test(branch)) return undefined;
  const patterns = protectedPatterns(config, cwd);
  if (isProtected(patterns, branch)) return undefined;
  const r = prLookup(cwd, branch, gh, run, now);
  let key: string | undefined;
  let line: string | undefined;
  if (r.kind === "unavailable") {
    key = `unavailable:${r.why}`;
    line = `saw: pr.after_merge check skipped: ${r.why}. It never blocks; run gh auth status to turn it back on.`;
  } else if (r.kind === "pr" && gone(r.pr.state)) {
    key = `${branch}:${r.pr.number}:${r.pr.state}`;
    line = `saw: PR #${r.pr.number} for ${branch} was ${gone(r.pr.state)}. Start a new branch from the updated base (saw branch fresh <type>/<kebab>) and open a new PR.`;
  } else if (r.kind === "pr" && r.pr.state === "OPEN" && r.pr.base && SAFE_REF.test(r.pr.base) && !isProtected(patterns, r.pr.base)) {
    // A stacked PR: its base branch's own PR merged, so it should target the default branch.
    const parent = prLookup(cwd, r.pr.base, gh, run, now);
    if (parent.kind === "pr" && parent.pr.state === "MERGED") {
      const into = parent.pr.base || branchSettings(config, cwd).base;
      key = `${branch}:${r.pr.number}:retarget:${into}`;
      line = `saw: PR #${r.pr.number} is stacked on ${r.pr.base}, whose PR #${parent.pr.number} merged. Retarget it: gh pr edit ${r.pr.number} --base ${into}`;
    }
  }
  if (!key || !line) return undefined;
  const dir = sawDir(cwd, run);
  if (!dir) return line;
  const file = join(dir, "pr-note.json");
  const seen = readJson<{ session?: string; said?: string[] }>(file, {});
  const said = seen.session === (session ?? "") ? seen.said ?? [] : [];
  if (said.includes(key)) return undefined;
  writeFileSync(file, JSON.stringify({ session: session ?? "", said: [...said, key] }) + "\n");
  return line;
}

// saw branch fresh <type>/<desc>: a new branch from origin/<base> with this branch's
// uncommitted changes and the commits made after its PR merged.
export function branchFresh(cwd: string, name: string, config: Table, run: Git = git, gh: GhCall = ghCall): string[] {
  if (!branchPattern(config).test(name)) throw new Error(`usage: saw branch fresh <type>/<kebab> (a new branch name such as feat/next-step)`);
  const base = branchSettings(config, cwd).base;
  if (!SAFE_REF.test(base)) throw new Error(`branch.base "${base}" is not a branch name`);
  const old = currentBranch(cwd, run);
  if (!old) throw new Error("saw branch fresh: not on a branch");
  if (run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], cwd).ok) throw new Error(`saw branch fresh: ${name} already exists`);
  const fetched = run(["fetch", "origin", base], cwd);
  if (!fetched.ok) throw new Error(`saw branch fresh: git fetch origin ${base} failed: ${fetched.out}`);
  // The commits made after the PR's last head; without gh, those whose change isn't in the base.
  const r = prLookup(cwd, old, gh, run);
  const head = r.kind === "pr" && /^[0-9a-f]{40}$/.test(r.pr.head) && run(["cat-file", "-e", `${r.pr.head}^{commit}`], cwd).ok ? r.pr.head : undefined;
  const list = head ? run(["rev-list", "--reverse", "--no-merges", `${head}..HEAD`], cwd) : run(["rev-list", "--reverse", "--no-merges", "--cherry-pick", "--right-only", `origin/${base}...HEAD`], cwd);
  if (!list.ok) throw new Error(`saw branch fresh: could not list the commits to carry: ${list.out}`);
  const commits = list.out.split("\n").map((s) => s.trim()).filter((s) => /^[0-9a-f]{40}$/.test(s));
  const dirty = run(["status", "--porcelain"], cwd);
  const tag = `saw branch fresh ${old} -> ${name} ${Date.now()}`;
  let stash: string | undefined;
  if (dirty.ok && dirty.out) {
    const pushed = run(["stash", "push", "--include-untracked", "-m", tag], cwd);
    if (!pushed.ok) throw new Error(`saw branch fresh: could not set the uncommitted changes aside: ${pushed.out}`);
    stash = run(["stash", "list", "--format=%H %gs"], cwd).out.split("\n").find((l) => l.endsWith(tag))?.split(" ")[0];
    if (!stash) throw new Error(`saw branch fresh: the uncommitted changes are in a stash named "${tag}"; nothing else changed`);
  }
  const keep = stash ? ` Your uncommitted changes are safe in stash ${stash}: git stash apply ${stash}` : "";
  const switched = run(["switch", "--no-track", "-c", name, `origin/${base}`], cwd);
  if (!switched.ok) throw new Error(`saw branch fresh: git switch -c ${name} origin/${base} failed: ${switched.out}.${keep}`);
  for (const c of commits) {
    if (run(["cherry-pick", c], cwd).ok) continue;
    run(["cherry-pick", "--abort"], cwd);
    throw new Error(`saw branch fresh: cherry-pick of ${c.slice(0, 12)} conflicts with origin/${base}; you are on ${name}, ${old} is unchanged. Pick it by hand: git cherry-pick ${c}.${keep}`);
  }
  if (stash) {
    if (!run(["stash", "apply", stash], cwd).ok) throw new Error(`saw branch fresh: ${name} is ready but the uncommitted changes conflict with it.${keep}`);
    const index = run(["stash", "list", "--format=%gd %gs"], cwd).out.split("\n").find((l) => l.endsWith(tag))?.split(" ")[0];
    if (index) run(["stash", "drop", index], cwd);
  }
  const draft = ((config.pr ?? {}) as { mode?: string }).mode === "ready" ? "" : " --draft";
  return [
    `saw branch: ${name} starts from origin/${base}; carried ${commits.length} commit${commits.length === 1 ? "" : "s"} from ${old}${stash ? " and the uncommitted changes" : ""}.`,
    `next: git push -u origin ${name}, then gh pr create --base ${base}${draft}`,
  ];
}
