// The git transport (plan 02, ADR 0003): the bus and board travel on an orphan branch
// (bus.branch, default saw-org) in the same repository, never main. Sync uses plumbing
// only (fetch, hash-object, mktree, commit-tree, update-ref, push), so the checkout,
// HEAD and index are never touched. Threads merge as a union of records, items by the
// higher rev, tombstones (pruned.json) as a union; everything pulled is checked first.
// A branch that holds anything but the bus is refused. A rejected (non-fast-forward)
// push fetches, merges and tries again.
// Pushing goes through autonomy: safety.push and autonomy.actions.push, the stricter wins.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { branchSettings } from "../../../cli/src/core-api";
import type { Table } from "../../../cli/src/core-api";
import { boardDir, getItem, ITEM_ID, validItem, withLock, writeJsonAtomic, type Evidence, type Item } from "./board";
import type { Process } from "./process";
import { acceptRemoteMessage, validAck } from "./records";
import { loadProcesses } from "./scope";
import { addRecords, fsTransport, mergeTombstones, parseLines, parseTombstones, prunedThreads, THREAD_ID, threadsDir, type BusRecord, type SyncOptions, type SyncResult, type Transport } from "./transport-fs";

// The only names a bus branch's tree holds at its root.
const BUS_ENTRIES = new Set(["board", "threads", "pruned.json"]);

const sameEvidence = (a: Evidence, b: Evidence): boolean => a.check === b.check && a.result === b.result && a.at === b.at && a.by === b.by;

// A peer's item as this copy keeps it: every field checked (validItem), and human
// evidence kept only if this copy already holds it. Only the owner records a human gate,
// on their own machine (saw board evidence ... human is owner-only), so human evidence
// that arrives from a peer is never trusted.
// The owner's own human evidence that theirs lacks is carried over (D3), so a peer's higher
// rev never drops it. With the item's process, a copy that moved past a human-gated stage
// this copy hasn't passed is refused (S3): a peer can't skip the owner's gate by pushing
// the item already beyond it.
// The process is this copy's (plan 03 H3): a copy whose process changed, or one with no
// process to judge it by, is refused.
export function acceptRemoteItem(theirs: unknown, mine: Item | undefined, process: Process | undefined): Item | undefined {
  if (!validItem(theirs) || !process) return undefined;
  if (mine && theirs.process !== mine.process) return undefined;
  const kept = theirs.evidence.filter((e) => e.check !== "human" || !!mine?.evidence.some((m) => sameEvidence(m, e)));
  const carried = (mine?.evidence ?? []).filter((m) => m.check === "human" && !kept.some((e) => sameEvidence(m, e)));
  const item = { ...theirs, evidence: [...kept, ...carried] };
  if (skipsHumanGate(process, mine, item)) return undefined;
  return item;
}

// Whether item stands past a human-gated stage that from (this copy; none: the process
// start) hasn't passed with human evidence.
export function skipsHumanGate(p: Process, from: Item | undefined, item: Item): boolean {
  const start = from?.stage ?? p.start ?? Object.keys(p.stages)[0];
  if (!start || !p.stages[start]) return false;
  const passed = (from?.evidence ?? []).some((e) => e.check === "human" && e.result === "pass");
  if (passed) return false;
  const finished = item.state === "done" && (from?.state !== "done");
  if (item.stage === start && !finished) return false;
  // Stages left on the way from start to item.stage (and item.stage itself when finished).
  const left = new Set<string>();
  const walk = (s: string, path: string[]): void => {
    if (path.includes(s)) return;
    if (s === item.stage) {
      for (const x of path) left.add(x);
      if (finished) left.add(s);
      return;
    }
    for (const n of p.stages[s]?.next ?? []) walk(n, [...path, s]);
  };
  walk(start, []);
  return [...left].some((s) => p.stages[s]?.gate === "human");
}

// A peer's thread records as this copy keeps them: messages checked and scanned for
// secrets (acceptRemoteMessage), acks checked; anything else is dropped. An ack by human is
// the owner's, made on their own machine, so one from a peer is dropped (S4).
export const acceptRemoteRecords = (records: BusRecord[], thread: string): BusRecord[] =>
  records.flatMap((r) => (typeof r.id === "string" ? [acceptRemoteMessage(r, thread)].filter((x): x is BusRecord => !!x) : validAck(r) && r.by !== "human" ? [r] : []));

const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const ATTEMPTS = 3;
const RANK: Record<string, number> = { never: 0, ask: 1, propose: 2, allow: 3, auto: 3 };

// The level for an autonomy action, the stricter of the given layers; suggest means never.
export function publishLevel(config: Table, ...levels: (string | undefined)[]): string {
  const autonomy = (config.autonomy ?? {}) as { level?: string };
  if (autonomy.level === "suggest") return "never";
  const known = levels.filter((l): l is string => !!l && l in RANK);
  return known.length ? known.reduce((a, b) => (RANK[b]! < RANK[a]! ? b : a)) : "ask";
}

// Whether to publish now, and the note when it is held.
export function publishDecision(level: string, explicit: boolean, what: string, how: string): { go: boolean; note?: string } {
  if (level === "never") return { go: false, note: `${what} held: autonomy ${what} is never` };
  if (RANK[level]! >= RANK.allow! || explicit) return { go: true };
  return { go: false, note: `${what} held: autonomy ${what} is ${level}; run ${how} to publish` };
}

export interface GitDeps {
  // Tests: runs right before each push (to race another clone).
  beforePush?: () => void;
}

export function gitTransport(cwd: string, config: Table, deps: GitDeps = {}): Transport {
  const local = fsTransport(cwd);
  const bus = (config.bus ?? {}) as { branch?: string };
  const branch = bus.branch || "saw-org";
  const ref = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;

  const env = (): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    // commit-tree needs an identity; a fresh machine or CI may have none.
    if (!run(["config", "user.email"]).out) Object.assign(e, { GIT_AUTHOR_NAME: e.GIT_AUTHOR_NAME ?? "saw", GIT_AUTHOR_EMAIL: e.GIT_AUTHOR_EMAIL ?? "saw@example.com", GIT_COMMITTER_NAME: e.GIT_COMMITTER_NAME ?? "saw", GIT_COMMITTER_EMAIL: e.GIT_COMMITTER_EMAIL ?? "saw@example.com" });
    return e;
  };
  function run(args: string[], input?: string | Buffer, e: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" }): { code: number; out: string; err: string; raw: Buffer } {
    const r = spawnSync("git", args, { cwd, input, env: e, timeout: 60_000, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
    const raw = r.stdout ?? Buffer.alloc(0);
    return { code: r.status ?? 1, out: raw.toString("utf8").trim(), err: (r.stderr ?? Buffer.alloc(0)).toString("utf8").trim() || (r.error?.message ?? ""), raw };
  }
  const revParse = (name: string): string | undefined => {
    const r = run(["rev-parse", "-q", "--verify", `${name}^{commit}`]);
    return r.code === 0 && r.out ? r.out : undefined;
  };

  function refused(): string | undefined {
    const current = run(["symbolic-ref", "--short", "-q", "HEAD"]).out;
    const base = branchSettings(config, cwd).base;
    if (!SAFE_BRANCH.test(branch) || branch.includes("..") || ["main", "master", base, current].includes(branch)) {
      return `bus.branch "${branch}" is refused: the bus branch is never main, the base branch or the checked-out branch`;
    }
    return undefined;
  }

  // What a branch tip holds at its root besides the bus; [] for a bus branch.
  function foreignEntries(commit: string): string[] {
    const ls = run(["ls-tree", "-z", "--name-only", commit]);
    if (ls.code !== 0) return ["(unreadable tree)"];
    return ls.raw.toString("utf8").split("\0").filter((n) => n && !BUS_ENTRIES.has(n));
  }
  const notBus = (where: string, commit: string | undefined): string | undefined => {
    const extra = commit ? foreignEntries(commit) : [];
    return extra.length ? `bus.branch "${branch}" is refused: ${where} isn't a bus branch (it holds ${extra.slice(0, 3).join(", ")}${extra.length > 3 ? ", ..." : ""}); pick another bus.branch` : undefined;
  };

  // Blobs of a commit's tree under threads/ and board/, and pruned.json, read with one cat-file --batch.
  function remoteFiles(commit: string): Map<string, Buffer> {
    const files = new Map<string, Buffer>();
    const ls = run(["ls-tree", "-r", "-z", "--full-tree", commit]);
    if (ls.code !== 0) return files;
    const entries = ls.raw.toString("utf8").split("\0").filter(Boolean).flatMap((line) => {
      const m = /^\d+ blob ([0-9a-f]+)\t(threads\/[^/]+\.jsonl|board\/[^/]+\.json|pruned\.json)$/.exec(line);
      return m ? [{ sha: m[1]!, path: m[2]! }] : [];
    });
    if (!entries.length) return files;
    const out = run(["cat-file", "--batch"], entries.map((e) => e.sha).join("\n") + "\n").raw;
    let pos = 0;
    for (const e of entries) {
      const nl = out.indexOf(10, pos);
      const header = out.subarray(pos, nl).toString("utf8");
      const size = Number(header.split(" ")[2]);
      if (!Number.isFinite(size)) break;
      files.set(e.path, out.subarray(nl + 1, nl + 1 + size));
      pos = nl + 1 + size + 1;
    }
    return files;
  }

  // Merge a remote tree into the local copy. Returns how many records or items came in.
  // Tombstones first, so a thread pruned anywhere is never merged back.
  function merge(commit: string): number {
    let pulled = 0;
    const files = remoteFiles(commit);
    const tombs = files.get("pruned.json");
    if (tombs) pulled += mergeTombstones(cwd, parseTombstones(tombs.toString("utf8"))).length;
    const pruned = prunedThreads(cwd);
    const loaded = loadProcesses(cwd, config);
    const processes = { get: (id: string): Process | undefined => {
      const found = loaded.get(id) as { process?: Process; value?: Process } | undefined;
      return found?.process ?? found?.value;
    } };
    for (const [path, blob] of files) {
      if (path === "pruned.json") continue;
      const name = path.slice(path.indexOf("/") + 1);
      if (path.startsWith("threads/")) {
        const thread = name.replace(/\.jsonl$/, "");
        if (THREAD_ID.test(thread) && !pruned[thread]) pulled += addRecords(cwd, thread, acceptRemoteRecords(parseLines(blob.toString("utf8")), thread));
        continue;
      }
      const id = name.replace(/\.json$/, "");
      if (!ITEM_ID.test(id)) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(blob.toString("utf8"));
      } catch {
        continue;
      }
      if ((raw as Item | null)?.id !== id) continue;
      mkdirSync(boardDir(cwd), { recursive: true });
      const file = join(boardDir(cwd), name);
      withLock(file, () => {
        const mine = getItem(cwd, id);
        const theirs = acceptRemoteItem(raw, mine, processes.get(mine?.process ?? (raw as Item).process));
        if (!theirs) return;
        // Higher rev wins; on a tie the later update does.
        if (!mine || theirs.rev > mine.rev || (theirs.rev === mine.rev && theirs.updated > mine.updated)) {
          writeJsonAtomic(file, theirs);
          pulled++;
        }
      });
    }
    return pulled;
  }

  // The local threads/ and board/ as one tree object.
  function localTree(): string | undefined {
    const sub = (dir: string, keep: (f: string) => boolean, prefix: string): string | undefined => {
      if (!existsSync(dir)) return undefined;
      const names = readdirSync(dir).filter(keep).sort();
      if (!names.length) return undefined;
      const shas = run(["hash-object", "-w", "--stdin-paths"], names.map((n) => join(dir, n)).join("\n") + "\n").out.split("\n");
      if (shas.length !== names.length) throw new Error(`git hash-object failed for ${prefix}/`);
      const tree = run(["mktree"], names.map((n, i) => `100644 blob ${shas[i]}\t${n}`).join("\n") + "\n");
      if (tree.code !== 0) throw new Error(`git mktree failed: ${tree.err}`);
      return tree.out;
    };
    const pruned = prunedThreads(cwd);
    const live = /^(thr_[0-9a-z_-]{1,64})\.jsonl$/;
    // A tombstoned thread is never published, even if a local append recreated its file.
    const threads = sub(threadsDir(cwd), (f) => {
      const m = live.exec(f);
      return !!m && !pruned[m[1]!];
    }, "threads");
    const board = sub(boardDir(cwd), (f) => /^(?:gol|epc|itm)_[0-9a-z]{6,40}\.json$/.test(f), "board");
    let tombs: string | undefined;
    if (Object.keys(pruned).length) {
      const h = run(["hash-object", "-w", "--stdin"], JSON.stringify(pruned, null, 2) + "\n");
      if (h.code !== 0) throw new Error(`git hash-object failed for pruned.json: ${h.err}`);
      tombs = h.out;
    }
    if (!threads && !board && !tombs) return undefined;
    // mktree wants its entries sorted by name.
    const lines = [...(board ? [`040000 tree ${board}\tboard`] : []), ...(tombs ? [`100644 blob ${tombs}\tpruned.json`] : []), ...(threads ? [`040000 tree ${threads}\tthreads`] : [])];
    const root = run(["mktree"], lines.join("\n") + "\n");
    if (root.code !== 0) throw new Error(`git mktree failed: ${root.err}`);
    return root.out;
  }

  const isAncestor = (a: string, b: string): boolean => run(["merge-base", "--is-ancestor", a, b]).code === 0;

  function sync(opts: SyncOptions = {}): SyncResult {
    const notes: string[] = [];
    const bad = refused();
    if (bad) return { ok: false, pulled: 0, pushed: 0, notes: [bad] };
    if (run(["rev-parse", "--git-dir"]).code !== 0) return { ok: false, pulled: 0, pushed: 0, notes: ["the git transport needs a git repository"] };
    const hasRemote = run(["remote", "get-url", "origin"]).code === 0;
    const level = publishLevel(config, ((config.safety ?? {}) as Table).push as string | undefined, (((config.autonomy ?? {}) as Table).actions as Table | undefined)?.push as string | undefined);
    let pulled = 0;
    let pushed = 0;
    const localNotBus = notBus(`the local branch ${branch}`, revParse(ref));
    if (localNotBus) return { ok: false, pulled, pushed, notes: [localNotBus] };
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let theirs: string | undefined;
      if (hasRemote) {
        const f = run(["fetch", "-q", "--no-tags", "origin", `+${ref}:${remoteRef}`]);
        if (f.code !== 0 && !/couldn't find remote ref|no such ref/i.test(f.err)) notes.push(`fetch failed: ${f.err.split("\n")[0]}`);
        theirs = f.code === 0 ? revParse(remoteRef) : undefined;
      }
      const remoteNotBus = notBus(`origin/${branch}`, theirs);
      if (remoteNotBus) return { ok: false, pulled, pushed, notes: [...notes, remoteNotBus] };
      if (theirs) pulled += merge(theirs);
      opts.beforeCommit?.();
      const mine = revParse(ref);
      const tree = localTree();
      let commit = mine;
      const parents = [mine, theirs].filter((p, i, a): p is string => !!p && a.indexOf(p) === i);
      const needed = parents.filter((p) => !parents.some((q) => q !== p && isAncestor(p, q)));
      const sameTree = (c: string): boolean => run(["rev-parse", `${c}^{tree}`]).out === tree;
      if (!tree && !needed.length) return { ok: true, pulled, pushed, notes: [...notes, "nothing to sync"] };
      if (needed.length === 1 && tree && sameTree(needed[0]!)) commit = needed[0]!;
      else if (tree) {
        const c = run(["commit-tree", tree, ...needed.flatMap((p) => ["-p", p]), "-m", "saw bus sync"], undefined, env());
        if (c.code !== 0) return { ok: false, pulled, pushed, notes: [...notes, `commit-tree failed: ${c.err}`] };
        commit = c.out;
      }
      if (commit && commit !== mine) {
        // Compare-and-swap on the local ref: a concurrent sync on this machine loses cleanly.
        const u = run(["update-ref", ref, commit, mine ?? ""]);
        if (u.code !== 0) {
          notes.push(`${branch} moved during sync: retrying (${attempt}/${ATTEMPTS})`);
          continue;
        }
      }
      if (!hasRemote || !commit || commit === theirs) return { ok: true, pulled, pushed, notes };
      const publish = publishDecision(level, !!opts.publish, "push", "saw bus sync --push");
      if (!publish.go) return { ok: true, pulled, pushed, notes: [...notes, publish.note!] };
      deps.beforePush?.();
      const p = run(["push", "-q", "origin", `${commit}:${ref}`], undefined, env());
      if (p.code === 0) {
        pushed++;
        return { ok: true, pulled, pushed, notes };
      }
      if (/non-fast-forward|fetch first|rejected|stale info/i.test(p.err)) {
        notes.push(`non-fast-forward: retrying (${attempt}/${ATTEMPTS})`);
        continue;
      }
      return { ok: false, pulled, pushed, notes: [...notes, `push failed: ${p.err.split("\n")[0]}`] };
    }
    return { ok: false, pulled, pushed, notes: [...notes, `gave up after ${ATTEMPTS} attempts; run saw bus sync again`] };
  }

  return { name: "git", append: local.append, read: local.read, threads: local.threads, sync };
}

