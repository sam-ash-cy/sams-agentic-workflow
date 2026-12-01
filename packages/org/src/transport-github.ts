// The github transport (plan 02): an optional mirror, behind features.bus_github (off by
// default). One issue per thread, one comment per record, the record as a fenced JSON
// block. Posting is an export: bodies are redacted (sanitize.ts redactText), and every
// post goes through autonomy.actions.bus_post. Anything read back from GitHub is
// external: anyone who can comment on the issue could have written it.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { redactText } from "../../../cli/src/core-api";
import { writeJsonAtomic } from "./board";
import { publishDecision, publishLevel } from "./transport-git";
import { acceptRemoteMessage } from "./records";
import { addRecords, fsTransport, orgDir, prunedThreads, recordKey, THREAD_ID, type BusRecord, type SyncOptions, type SyncResult, type Transport } from "./transport-fs";

export interface GhIssue {
  number: number;
  title: string;
}

export interface GhApi {
  issues(): GhIssue[];
  createIssue(title: string, body: string): number;
  comments(issue: number): string[];
  comment(issue: number, body: string): void;
}

const TITLE = /^saw-org: (thr_[0-9a-z_-]{1,64})$/;
const BLOCK = /```json\n([\s\S]*?)\n```/;

export const commentBody = (r: BusRecord): string => {
  const safe = typeof r.body === "string" ? { ...r, body: redactText(r.body) } : r;
  return "saw bus record\n\n```json\n" + JSON.stringify(safe) + "\n```\n";
};

function parseComment(body: string): BusRecord | undefined {
  const m = BLOCK.exec(body);
  if (!m) return undefined;
  try {
    const r = JSON.parse(m[1]!) as unknown;
    return r && typeof r === "object" && !Array.isArray(r) && recordKey(r as BusRecord) ? (r as BusRecord) : undefined;
  } catch {
    return undefined;
  }
}

// A record read back from an issue, as this copy keeps it. Anyone who can comment could
// have written it, so: acks are dropped (a commenter could clear any inbox), a message
// must be well formed, on the issue's thread and free of secrets, it is always external,
// and its sender is marked github:<from> so it can't pass for a local role.
export function pulledMessage(r: BusRecord, thread: string): BusRecord | undefined {
  if (typeof r.id !== "string") return undefined;
  const m = acceptRemoteMessage({ ...r, trust: "external" }, thread);
  if (!m) return undefined;
  const from = String(m.from);
  return { ...m, from: from.startsWith("github:") ? from : `github:${from}` };
}

// An in-memory GitHub for tests (plan 02: the github transport is tested against a fake).
export function fakeGitHub(): GhApi & { posted(): string[] } {
  const issues: (GhIssue & { comments: string[] })[] = [];
  const posted: string[] = [];
  return {
    issues: () => issues.map(({ number, title }) => ({ number, title })),
    createIssue(title) {
      const number = issues.length + 1;
      issues.push({ number, title, comments: [] });
      return number;
    },
    comments: (n) => [...(issues.find((i) => i.number === n)?.comments ?? [])],
    comment(n, body) {
      issues.find((i) => i.number === n)!.comments.push(body);
      posted.push(body);
    },
    posted: () => [...posted],
  };
}

// The real API through the gh CLI (its own auth; nothing is read from the environment here).
export function ghCli(cwd: string): GhApi {
  const gh = (args: string[], input?: string): string => {
    const r = spawnSync("gh", args, { cwd, input, encoding: "utf8", timeout: 60_000, stdio: ["pipe", "pipe", "pipe"] });
    if (r.status !== 0) throw new Error(`gh ${args[0]} ${args[1] ?? ""}: ${(r.stderr || r.error?.message || "failed").trim().split("\n")[0]}`);
    return r.stdout;
  };
  return {
    issues: () => (JSON.parse(gh(["issue", "list", "--state", "all", "--search", "saw-org: in:title", "--json", "number,title", "--limit", "1000"])) as GhIssue[]).filter((i) => TITLE.test(i.title)),
    createIssue(title, body) {
      const url = gh(["issue", "create", "--title", title, "--body-file", "-"], body).trim();
      const n = Number(/\/issues\/(\d+)\s*$/.exec(url)?.[1]);
      if (!Number.isInteger(n)) throw new Error(`gh issue create: unexpected output ${url.slice(0, 80)}`);
      return n;
    },
    comments: (n) => ((JSON.parse(gh(["issue", "view", String(n), "--json", "comments"])) as { comments: { body: string }[] }).comments ?? []).map((c) => c.body),
    comment(n, body) {
      gh(["issue", "comment", String(n), "--body-file", "-"], body);
    },
  };
}

export function githubTransport(cwd: string, config: Table, api: GhApi): Transport {
  const local = fsTransport(cwd);
  const statePath = join(orgDir(cwd), "github.json");
  const readState = (): Set<string> => {
    try {
      return new Set(existsSync(statePath) ? ((JSON.parse(readFileSync(statePath, "utf8")) as { posted?: string[] }).posted ?? []) : []);
    } catch {
      return new Set();
    }
  };

  function sync(opts: SyncOptions = {}): SyncResult {
    if (!((config.features ?? {}) as Record<string, boolean>).bus_github) return { ok: false, pulled: 0, pushed: 0, notes: ["features.bus_github is off: the github mirror ships off by default"] };
    const notes: string[] = [];
    let pulled = 0;
    let pushed = 0;
    const remote = new Set<string>();
    const byThread = new Map<string, number>();
    const pruned = prunedThreads(cwd);
    try {
      for (const issue of api.issues()) {
        const thread = TITLE.exec(issue.title)?.[1];
        if (!thread) continue;
        byThread.set(thread, issue.number);
        // A pruned thread stays pruned, whatever the issue still holds.
        if (pruned[thread]) continue;
        const records = api.comments(issue.number).flatMap((c) => {
          const r = parseComment(c);
          if (!r) return [];
          const kept = pulledMessage(r, thread);
          // Our own posts come back too: keep their key, so they aren't posted again. Only
          // an accepted record's key: a forged one must not block the real record (D6).
          if (kept) remote.add(recordKey(r)!);
          return kept ? [kept] : [];
        });
        pulled += addRecords(cwd, thread, records);
      }
      opts.beforeCommit?.();
      const posted = readState();
      const toPost = local.threads().filter((t) => !pruned[t]).flatMap((t) => local.read(t).filter((r) => !remote.has(recordKey(r)!) && !posted.has(recordKey(r)!)).map((r) => ({ t, r })));
      if (toPost.length) {
        const level = publishLevel(config, (((config.autonomy ?? {}) as Table).actions as Table | undefined)?.bus_post as string | undefined);
        const decision = publishDecision(level, !!opts.publish, "bus_post", "saw bus sync --post");
        if (!decision.go) notes.push(`${decision.note} (${toPost.length} record(s) waiting)`);
        else {
          for (const { t, r } of toPost) {
            if (!THREAD_ID.test(t)) continue;
            let n = byThread.get(t);
            if (n === undefined) {
              n = api.createIssue(`saw-org: ${t}`, `Mirror of saw bus thread ${t}. Records are posted by saw bus sync --post; replies here are read back as external.`);
              byThread.set(t, n);
            }
            api.comment(n, commentBody(r));
            posted.add(recordKey(r)!);
            pushed++;
            // Saved after each post, so a failure part way never posts a record twice.
            mkdirSync(orgDir(cwd), { recursive: true });
            writeJsonAtomic(statePath, { posted: [...posted].sort() });
          }
        }
      }
    } catch (e) {
      return { ok: false, pulled, pushed, notes: [...notes, (e as Error).message] };
    }
    return { ok: true, pulled, pushed, notes };
  }

  return { name: "github", append: local.append, read: local.read, threads: local.threads, sync };
}
