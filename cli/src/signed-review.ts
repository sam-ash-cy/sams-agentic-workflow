// verify.require_review_evidence = "signed" (ADR 0002): a review check passes only
// when the matching reviewer subagent's SubagentStop hook signs its verdict. The
// record holds the verdict JSON, the transcript path and the tree it reviewed,
// signed with the machine's review key (see review-session.ts), which no tool may
// read; a line written into the file by hand, or a review of an older tree, doesn't count.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Table } from "./defaults";
import { logEvent } from "./events";
import { keyedDigest, sameDigest } from "./review-session";
import { writeShaped } from "./routing-guard";
import { handbackMessage, subagentEdits, transcriptReadable } from "./subagent";
import { currentTask, taskDiff, treeFingerprint, type Task } from "./task";

// Reviewer agent -> the check its signed verdict passes or fails.
export const REVIEWER_CHECKS: Record<string, string> = {
  "code-reviewer": "code_review",
  "security-reviewer": "security_review",
  "scope-reviewer": "scope_review",
  "data-reviewer": "data_review",
  "port-reviewer": "port_review",
};
export const REVIEW_CHECKS = Object.values(REVIEWER_CHECKS);
// Findings a reviewer is less sure of than this are dropped (ADR 0002).
export const MIN_CONFIDENCE = 80;

export const signedMode = (config: Table): boolean =>
  ((config.verify ?? {}) as { require_review_evidence?: string }).require_review_evidence === "signed";

// "sams-agentic-workflow:code-reviewer" (a plugin agent) or "code-reviewer".
export const reviewerCheck = (agentType: unknown): string | undefined =>
  typeof agentType === "string" ? REVIEWER_CHECKS[agentType.slice(agentType.lastIndexOf(":") + 1)] : undefined;

export interface Finding {
  severity: string;
  confidence: number;
  file?: string;
  line?: number;
  evidence?: string;
}

export interface Verdict {
  verdict: "pass" | "fail";
  findings: Finding[];
}

// The reviewer's final JSON verdict: the last {...} in the message with a pass or
// fail "verdict" (fenced or bare). undefined when there is none.
export function parseVerdict(message: unknown): Verdict | undefined {
  if (typeof message !== "string") return undefined;
  const candidates = [...message.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].map((m) => m[1]!);
  const bare = message.lastIndexOf('{"verdict"');
  if (bare >= 0) candidates.push(message.slice(bare));
  for (const text of candidates.reverse()) {
    try {
      const v = JSON.parse(text) as { verdict?: unknown; findings?: unknown };
      if (v.verdict !== "pass" && v.verdict !== "fail") continue;
      const findings = (Array.isArray(v.findings) ? v.findings : [])
        .filter((f): f is Finding => typeof f === "object" && f !== null && Number((f as Finding).confidence) >= MIN_CONFIDENCE)
        .map((f) => ({
          severity: /^(critical|high|medium|low|info)$/i.test(String(f.severity)) ? String(f.severity).toLowerCase() : "unknown",
          confidence: Number(f.confidence),
          file: typeof f.file === "string" ? oneLine(f.file, 200) : undefined,
          line: typeof f.line === "number" && Number.isInteger(f.line) ? f.line : undefined,
          evidence: typeof f.evidence === "string" ? oneLine(f.evidence, 500) : undefined,
        }));
      return { verdict: v.verdict, findings };
    } catch {
      // Not JSON (or a truncated block): try the one before.
    }
  }
  return undefined;
}

export interface SignedReview extends Verdict {
  at: string;
  task: string;
  agent_type: string;
  agent_id: string;
  check: string;
  transcript: string;
  tree: string;
  sig: string;
}

const file = (cwd: string): string => join(cwd, ".saw", "signed-reviews.jsonl");

// The git tree id of the working state: HEAD plus every change, untracked files included
// (ignored ones, like .saw, left out). Committing the reviewed change keeps the same id;
// any later change moves it. Built in a copy of the index, so the real one is untouched.
function workingTreeId(cwd: string): string | undefined {
  const run = (args: string[], env?: Record<string, string>): string | undefined => {
    const p = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 15000, env: env ? { ...process.env, ...env } : process.env });
    return p.status === 0 ? p.stdout.trim() : undefined;
  };
  const index = run(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (!index) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "saw-tree-"));
  const copy = join(dir, "index");
  try {
    if (existsSync(index)) copyFileSync(index, copy);
    const env = { GIT_INDEX_FILE: copy };
    // .saw holds the signatures themselves; it never counts, ignored or not.
    if (run(["add", "-A", "--", ".", ":(exclude).saw"], env) === undefined) return undefined;
    return run(["write-tree"], env) || undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// What a signature binds to: the working tree id, or (no git) a hash of the changes.
// The id costs a temp-index `git add`, so it's reused while HEAD and the changed files'
// fingerprint stay the same (a status check asks for it once per reviewer).
const treeCache = new Map<string, { key: string; id: string }>();
export function treeHash(cwd: string): string {
  const fp = treeFingerprint(cwd) ?? {};
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", windowsHide: true, timeout: 15000 });
  const key = `${head.status === 0 ? head.stdout.trim() : ""}|${JSON.stringify(Object.keys(fp).sort().map((k) => [k, fp[k]]))}`;
  const hit = treeCache.get(cwd);
  if (hit && hit.key === key) return hit.id;
  const id = workingTreeId(cwd);
  if (id) {
    treeCache.set(cwd, { key, id: `tree:${id}` });
    return `tree:${id}`;
  }
  const sorted = Object.keys(fp).sort().map((k) => [k, fp[k]]);
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

const payload = (r: Omit<SignedReview, "sig">): string =>
  JSON.stringify([r.at, r.task, r.agent_type, r.agent_id, r.check, r.verdict, r.findings, r.transcript, r.tree]);

// SubagentStop: sign a reviewer's verdict for the open task. Nothing is signed for a
// non-reviewer, a message without a verdict, no open task, or a reviewer that edited files.
export function signReview(
  cwd: string,
  config: Table,
  input: { agent_type?: unknown; agent_id?: unknown; last_assistant_message?: unknown; agent_transcript_path?: unknown },
): SignedReview | undefined {
  const check = reviewerCheck(input.agent_type);
  const task = currentTask(cwd);
  if (!check || !task) return undefined;
  const agent = String(input.agent_type);
  const transcript = typeof input.agent_transcript_path === "string" ? input.agent_transcript_path : "";
  // No readable transcript, no check that the reviewer stayed read-only: not signed.
  if (!transcriptReadable(transcript)) {
    logEvent(cwd, config, "warn", "review.unsigned", `${agent} has no readable transcript, so its verdict isn't signed`, { agent });
    return undefined;
  }
  if (subagentEdits(transcript).length) {
    logEvent(cwd, config, "warn", "review.unsigned", `${agent} edited files, so its verdict isn't signed: reviewers are read-only`, { agent });
    return undefined;
  }
  // A reviewer may end with a hand-back tool call; its message carries the verdict then.
  let v = parseVerdict(input.last_assistant_message) ?? parseVerdict(handbackMessage(transcript));
  // SubagentStop can fire before the hand-back line is flushed: look again for up to a second.
  for (let i = 0; !v && i < 10; i++) {
    Bun.sleepSync(100);
    v = parseVerdict(handbackMessage(transcript));
  }
  if (!v) {
    logEvent(cwd, config, "warn", "review.unsigned", `${agent} ended without a JSON verdict, so ${check} isn't signed`, { agent });
    return undefined;
  }
  const record: Omit<SignedReview, "sig"> = {
    at: new Date().toISOString(),
    task: task.started,
    agent_type: agent,
    agent_id: typeof input.agent_id === "string" ? input.agent_id : "",
    check,
    verdict: v.verdict,
    findings: v.findings,
    transcript,
    tree: treeHash(cwd),
  };
  const sig = keyedDigest(payload(record), true)!;
  const signed = { ...record, sig };
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  appendFileSync(file(cwd), JSON.stringify(signed) + "\n");
  logEvent(cwd, config, "info", "review.signed", `${agent} signed ${check}: ${v.verdict} (${v.findings.length} finding(s))`, { agent, check, verdict: v.verdict });
  return signed;
}

// The task's records whose signature still matches, oldest first.
export function signedReviews(cwd: string, task: Task): SignedReview[] {
  let text = "";
  try {
    text = readFileSync(file(cwd), "utf8");
  } catch {
    return [];
  }
  const out: SignedReview[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as SignedReview;
      if (r.task !== task.started) continue;
      const { sig, ...rest } = r;
      if (sameDigest(sig, keyedDigest(payload(rest), false))) out.push(r);
    } catch {
      // A partial line: skip it.
    }
  }
  return out;
}

// verify.max_review_rounds (0 = no cap).
export const maxReviewRounds = (config: Table): number => Number(((config.verify ?? {}) as { max_review_rounds?: number }).max_review_rounds ?? 0);

// Signed rounds for a check on this task, and the latest one's open findings, one line each.
export function reviewRounds(cwd: string, task: Task, check: string): { rounds: number; findings: string[] } {
  const records = signedReviews(cwd, task).filter((r) => r.check === check);
  const latest = records.at(-1);
  const findings = latest && latest.verdict === "fail"
    ? latest.findings.map((f) => `${f.severity} ${f.file ?? "?"}${f.line ? `:${f.line}` : ""}${f.evidence ? ` ${f.evidence.slice(0, 160)}` : ""}`)
    : [];
  return { rounds: records.length, findings };
}

// The latest signed verdict for a check; "stale" when it reviewed another tree.
export function signedVerdict(cwd: string, task: Task, check: string): "pass" | "fail" | "stale" | undefined {
  const latest = signedReviews(cwd, task).filter((r) => r.check === check).pop();
  if (!latest) return undefined;
  return latest.tree === treeHash(cwd) ? latest.verdict : "stale";
}

export interface Reviewers {
  checks: string[];
  skipped: { check: string; why: string }[];
}

const SENSITIVE = /(^|\/)(auth|authn|authz|crypto|secrets?|security|oauth|session)([/._-]|$)|^\.github\/|(^|\/)\.gitlab-ci|(^|\/)ci\.ya?ml$/i;
const DATA = /(^|\/)(migrations?|db|database|schema|models?|repositor(y|ies)|prisma|sql)([/._-]|$)|\.sql$/i;
const DOCS = /\.(md|mdx|markdown|txt|rst|adoc)$/i;

// Which reviewers this diff needs (plan 00): ≤10 changed lines code + security, ≤100
// add scope, more the full set; auth, crypto, secrets and CI paths always get the full
// set; data paths add data; --port-from adds port. Docs-only changes skip security
// (D39) and the trivial tier gets one code review with its security section (D20).
export function selectReviewers(cwd: string, config: Table, task: Task): Reviewers {
  const diff = taskDiff(cwd, task) ?? new Map<string, number>();
  const paths = [...diff.keys()];
  let lines = 0;
  for (const n of diff.values()) lines += n;
  const critical = (((config.routing ?? {}) as { critical_paths?: string[] }).critical_paths ?? []).map((g) => new Bun.Glob(g));
  const sensitive = paths.find((p) => SENSITIVE.test(p) || critical.some((g) => g.match(p)));
  const data = paths.find((p) => DATA.test(p));
  const all = ["code_review", "security_review", "scope_review", "data_review"];
  const skipped: Reviewers["skipped"] = [];
  const skip = (checks: string[], why: string): void => {
    for (const check of checks) skipped.push({ check, why });
  };
  let checks: string[];
  if (sensitive) checks = all;
  else if (paths.length && paths.every((p) => DOCS.test(p))) {
    checks = ["code_review"];
    skip(["security_review", "scope_review", "data_review"], "docs-only change: no config, CI or code changed (D39)");
  } else if (task.tier === "trivial") {
    checks = ["code_review"];
    skip(["security_review", "scope_review", "data_review"], "trivial tier: one code review with its security section (D20)");
  } else if (lines <= 10) {
    checks = ["code_review", "security_review"];
    if (data) checks.push("data_review");
    else skip(["data_review"], `${lines} line(s) changed and no data paths`);
    skip(["scope_review"], `${lines} line(s) changed (≤10)`);
  } else if (lines <= 100) {
    checks = ["code_review", "security_review", "scope_review"];
    if (data) checks.push("data_review");
    else skip(["data_review"], `${lines} lines changed (≤100) and no data paths`);
  } else checks = all;
  if (task.port_from) checks.push("port_review");
  else skip(["port_review"], "no --port-from source repository");
  return { checks, skipped };
}

// The reviewer agents whose check the status still needs (missing or failed), in selection order.
export function reviewersToRun(status: { missing: string[]; failed: string[]; reviewers?: Reviewers }): string[] {
  const agents = Object.fromEntries(Object.entries(REVIEWER_CHECKS).map(([agent, check]) => [check, agent]));
  return (status.reviewers?.checks ?? []).filter((c) => status.missing.includes(c) || status.failed.includes(c)).map((c) => agents[c]!);
}

// The Stop and guard wording for reviews under "signed": which agents to run, not saw task record.
export function reviewerAdvice(status: { missing: string[]; failed: string[]; reviewers?: Reviewers }): string {
  const agents = reviewersToRun(status);
  if (!agents.length) return "";
  return ` Run the ${agents.join(", ")} agent${agents.length === 1 ? "" : "s"} on the diff: each one's SubagentStop hook signs its verdict, which is the only review evidence that counts.`;
}

const GIT_WRITE = /(?:^|[;&|\n("'`]\s*)git\s+(?:(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?)\s+)*(commit|push|merge|rebase|reset|checkout|switch|stash|apply|am|cherry-pick|tag)\b/;
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

// A reviewer's shell is an allowlist, not a denylist: every segment must be a read or a
// test run. Interpreters (bun -e, node, python), cp, touch, patch and find -exec are out.
const READ_GIT = ["diff", "status", "log", "show", "ls-files", "grep", "blame", "rev-parse", "branch", "merge-base", "cat-file"];
const READ_COMMANDS = ["ls", "cat", "head", "tail", "wc", "grep", "rg", "pwd", "echo", "trail", "graft", "file", "stat", "which", "type", "dir", "cut", "true"].filter((c) => c !== "file");
function readOnlyCommand(segment: string): boolean {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  // An env prefix (GIT_EXTERNAL_DIFF=..., PAGER=...) can make an allowed command run a program.
  if (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) return false;
  const [cmd, ...args] = words;
  if (!cmd) return true;
  if (cmd === "git") {
    let i = 0;
    while (args[i] === "--no-pager" || args[i] === "-C") i += args[i] === "-C" ? 2 : 1;
    const sub = args[i];
    if (sub === "branch") return !args.slice(i + 1).some((a) => !a.startsWith("-") || /^-(d|D|m|M|c|C|f)$|^--(delete|move|copy|force|set-upstream)/.test(a));
    // --output writes a file; grep -O / --open-files-in-pager and --ext-diff / --textconv run programs.
    // git takes any unique prefix of a long option (--open= is --open-files-in-pager), so
    // match prefixes: --o* (output, open-files-in-pager), --ext*, --textc*, and -O.
    return READ_GIT.includes(sub ?? "") && !args.some((a) => /^--(o|ext|textc)|^-[A-Za-z]*O/.test(a));
  }
  // The project's own test script, by name; no --preload or other runner flags.
  if (cmd === "bun" || cmd === "npm" || cmd === "pnpm" || cmd === "yarn") return args[0] === "run" && /^test(:[\w-]+)?$/.test(args[1] ?? "") && !args.slice(2).some((a) => a.startsWith("-"));
  // sed can run commands (e) and write files (w): reviewers read with the Read tool instead.
  if (cmd === "find") return !args.some((a) => /^-(exec|ok|delete|fprint|fls)/.test(a));
  if (cmd === "rg") return !args.some((a) => /^--pre\b/.test(a));
  if (cmd === "trail" || cmd === "graft") return ["ask", "skeleton", "grep", "callers", "map", "status"].includes(args[0] ?? "");
  // Moving around changes nothing; the commands after it are checked on their own.
  if (cmd === "cd" || cmd === "pushd" || cmd === "popd") return true;
  // saw's read-only views; record, set, sync and the rest write state.
  if (cmd === "saw") return (args[0] === "task" && args[1] === "status") || (args[0] === "config" && ["get", "show"].includes(args[1] ?? "")) || args[0] === "outline";
  return READ_COMMANDS.includes(cmd);
}
export function readOnlyShell(command: string): boolean {
  // Plain words only. Quotes, $, backticks, parentheses, braces, backslashes, ;, ! and
  // redirects (bar 2>&1 and >/dev/null) are shell syntax that four review rounds showed a
  // pattern check can't fully see through, so a reviewer's Bash may not use any of them.
  // Searching with quoted patterns is what the Grep tool is for.
  const plain = command.replace(/\s2>&1(?=$|\s)/g, " ").replace(/\s\d?>\s*\/dev\/null(?=$|\s)/g, " ");
  if (/[^A-Za-z0-9_./:=@,+%*\s&|-]/.test(plain)) return false;
  // An escaped quote outside quotes (\' or \") fools the quote masking below, which
  // would hide a redirect or $( ) behind it. Reviewers don't need it: deny.
  // Checked on the raw command (masking first would swallow the escape); fails closed.
  if (/\\["']/.test(command)) return false;
  // Quoted text is data; command substitution and process substitution can run anything.
  const bare = command.replace(/'[^']*'/g, "Q").replace(/"(?:[^"\\$`]|\\.)*"/g, "Q");
  if (/\$\(|`|<\(|>\(/.test(bare)) return false;
  // Any redirect but a descriptor copy (2>&1) or /dev/null can write a file: >, >>, >|,
  // >&word, &>, <> all count. Input redirects (< file) only read.
  const redirects = bare.replace(/\d*>&\d+(?=$|[\s;&|])/g, " ").replace(/(?:\d|&)?>>?\s*\/dev\/null(?=$|[\s;&|])/g, " ");
  if (/>|<>/.test(redirects)) return false;
  // A descriptor copy (2>&1) writes nothing; drop it so its & isn't read as a background split.
  // Anchored: >&1evil is a redirect to the file "1evil", not a descriptor copy.
  const split = (s: string): string[] => s.replace(/\d*>&\d+(?=$|[\s;&|])/g, " ").split(/\s*(?:&&|\|\||;|\||&|\n)\s*/);
  // Structure from the blanked copy; flags from a quote-stripped one, so '--output=x' is
  // still seen. Splitting the stripped copy can only add segments: it fails closed.
  return split(bare).every(readOnlyCommand) && split(command.replace(/["'\\]/g, "")).every(readOnlyCommand);
}

// One line, bounded: reviewer text goes back into the main session's context.
const oneLine = (s: string, max: number): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

// PreToolUse: reviewer agents are read-only. They may read, search and run tests, never
// edit, write through the shell, or change git state.
export function reviewerGuard(input: { tool_name?: string; agent_type?: unknown; tool_input?: { command?: unknown } }): { decision: "deny"; reason: string } | undefined {
  if (!reviewerCheck(input.agent_type)) return undefined;
  const tool = input.tool_name ?? "";
  const command = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
  const bad = EDIT_TOOLS.includes(tool) || (tool === "Bash" && (writeShaped(command) || GIT_WRITE.test(command) || !readOnlyShell(command)));
  return bad ? { decision: "deny", reason: `${String(input.agent_type)} is a read-only reviewer: it reads, searches and runs tests, and reports findings for the main session to fix` } : undefined;
}
