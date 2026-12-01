// verify.require_review_evidence = "signed" (ADR 0002): a review check passes only
// when the matching reviewer subagent's SubagentStop hook signs its verdict. The
// record holds the verdict JSON, the transcript path and the tree it reviewed,
// signed with the machine's review key (see review-session.ts), which no tool may
// read; a line written into the file by hand, or a review of an older tree, doesn't count.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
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
  // The checkout reviewed, when it isn't the launching session's folder (a sibling worktree).
  checkout?: string;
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
      const v = JSON.parse(text) as { verdict?: unknown; findings?: unknown; checkout?: unknown };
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
      const checkout = typeof v.checkout === "string" && v.checkout.trim() ? oneLine(v.checkout.trim(), 500) : undefined;
      return checkout ? { verdict: v.verdict, findings, checkout } : { verdict: v.verdict, findings };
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
  if (!check) return undefined;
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
    if (currentTask(cwd)) logEvent(cwd, config, "warn", "review.unsigned", `${agent} ended without a JSON verdict, so ${check} isn't signed`, { agent });
    return undefined;
  }
  // A reviewer launched here may have reviewed a sibling worktree; sign it there.
  const target = reviewTarget(cwd, v.checkout, transcript);
  if (!target) {
    logEvent(cwd, config, "warn", "review.unsigned", `${agent} named checkout ${v.checkout}, which isn't a worktree of this repo it looked at, so ${check} isn't signed`, { agent });
    return undefined;
  }
  return signIn(target, config, check, agent, input, transcript, v);
}

const normPath = (p: string): string => resolvePath(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const gitCommonDir = (cwd: string): string | undefined => {
  const p = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8", windowsHide: true, timeout: 15000 });
  return p.status === 0 ? normPath(p.stdout.trim()) : undefined;
};

// The checkout a verdict is for: cwd, or the worktree the verdict names when it shares
// cwd's repository and the reviewer's transcript shows it worked there. undefined: refuse.
function reviewTarget(cwd: string, checkout: string | undefined, transcript: string): string | undefined {
  if (!checkout || normPath(checkout) === normPath(cwd)) return cwd;
  if (!existsSync(checkout)) return undefined;
  const common = gitCommonDir(cwd);
  if (!common || gitCommonDir(checkout) !== common) return undefined;
  const seen = readFileSync(transcript, "utf8").replace(/\\\\/g, "/").replace(/\\/g, "/").toLowerCase();
  const want = normPath(checkout);
  // Git Bash spells C:/x as /c/x.
  const bash = want.replace(/^([a-z]):/, "/$1");
  return seen.includes(want) || seen.includes(bash) ? resolvePath(checkout) : undefined;
}

function signIn(cwd: string, config: Table, check: string, agent: string, input: { agent_id?: unknown }, transcript: string, v: Verdict): SignedReview | undefined {
  const task = currentTask(cwd);
  if (!task) return undefined;
  // verify.max_review_rounds: past the cap a verdict no longer counts; the owner decides.
  if (capReached(cwd, config, task, check)) {
    logEvent(cwd, config, "warn", "review.capped", `${agent} ran past the ${check} review cap, so its verdict isn't recorded: the owner reopens or waives`, { agent, check });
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

// saw task waive: the owner skips a check (a review, or a mechanical check such as test) on one task. Signed with the review key like a
// verdict, so a line written into the file by hand doesn't count, and the guard denies
// the command to the agent (WAIVE_COMMAND): only the owner, in their own shell, waives.
// The guard's check is a speed bump with a clear message (quotes stripped, a saw or
// main.ts call only, so a commit message naming it is fine); waiveReview's own
// terminal check is what holds, however the agent reaches it.
const WAIVE_CALL = /(?:^|[;&|\n(])\s*(?:\S+\s+)?\S*(?:\bsaw|main\.ts)\S*\s+task\s+(?:waive|reopen)\b/;
export const isWaiveCommand = (command: string): boolean => WAIVE_CALL.test(command.replace(/["'`]/g, ""));

// Owner only: refuse inside Claude Code (its shells carry CLAUDECODE) or with no terminal
// on stdin (tool calls and hooks have none).
export function ownerTerminal(ctx: { tty: boolean; env: Record<string, string | undefined> }): string | undefined {
  if (ctx.env.CLAUDECODE || ctx.env.CLAUDE_CODE_ENTRYPOINT || !ctx.tty) return "only you can waive a check: run `saw task waive <check> --reason \"<why>\"` in your own terminal, outside Claude Code";
  return undefined;
}
const waiverFile = (cwd: string): string => join(cwd, ".saw", "review-waivers.jsonl");
interface Waiver {
  at: string;
  task: string;
  check: string;
  reason: string;
  sig: string;
}
const waiverPayload = (w: Omit<Waiver, "sig">): string => JSON.stringify(["waive", w.at, w.task, w.check, w.reason]);

export function waiveReview(cwd: string, task: Task, check: string, reason: string, ctx = { tty: !!process.stdin.isTTY, env: process.env as Record<string, string | undefined> }): void {
  const notOwner = ownerTerminal(ctx);
  if (notOwner) throw new Error(notOwner);
  recordWaiver(cwd, task, check, reason);
}

// saw task waive <check> [<check>...]: several at once, all checked before any is written.
export function waiveReviews(cwd: string, task: Task, checks: string[], reason: string, ctx = { tty: !!process.stdin.isTTY, env: process.env as Record<string, string | undefined> }): void {
  const notOwner = ownerTerminal(ctx);
  if (notOwner) throw new Error(notOwner);
  if (!checks.length) throw new Error("name at least one check to waive");
  for (const c of checks) if (!CHECK_NAME.test(c)) throw new Error(`"${c}" is not a check name (one of the task's checks, e.g. ${REVIEW_CHECKS[0]} or test)`);
  for (const c of checks) recordWaiver(cwd, task, c, reason);
}

// The owner's own prompt (UserPromptSubmit: typed by the owner, never by the agent) saying
// to stop or skip the reviews waives every review on the open task, and tells the agent to
// stop its reviewers and ask once whether to skip them for good.
const STOP_REVIEWS = /\b(stop|skip|no more|enough|cancel|kill|drop|forget|fuck off with|leave)\b[^.!?\n]{0,30}\breview/i;
const NOT_STOP = /\b(don'?t|do not|never|keep)\s+(stop|skip|cancel|kill|drop)/i;
export function stopReviewsFromPrompt(cwd: string, prompt: string): string | undefined {
  if (!STOP_REVIEWS.test(prompt) || NOT_STOP.test(prompt)) return undefined;
  const task = currentTask(cwd);
  if (!task) return undefined;
  const why = `stopped by the owner's prompt: "${prompt.replace(/\s+/g, " ").trim().slice(0, 120)}"`;
  for (const check of REVIEW_CHECKS) recordWaiver(cwd, task, check, why);
  return "The owner stopped the reviews in this prompt. Stop every running reviewer now (TaskStop) and start none, whatever the Stop hook says; saw recorded this task's reviews as waived by the owner. Then ask once whether they want the reviews skipped for this task or run later.";
}

// A check name as the tiers list it: code_review, test, skill:<name>.
const CHECK_NAME = /^[a-z][\w.:-]{0,63}$/i;

function recordWaiver(cwd: string, task: Task, check: string, reason: string): void {
  if (!CHECK_NAME.test(check)) throw new Error(`"${check}" is not a check name (one of the task's checks, e.g. ${REVIEW_CHECKS[0]} or test)`);
  const why = reason.replace(/\s+/g, " ").trim();
  if (!why) throw new Error('--reason "<why>" is required');
  const record = { at: new Date().toISOString(), task: task.started, check, reason: why };
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  appendFileSync(waiverFile(cwd), JSON.stringify({ ...record, sig: keyedDigest(waiverPayload(record), true)! }) + "\n");
}

// The task's waived checks whose signature matches: check -> reason (the latest wins).
export function waivedReviews(cwd: string, task: Task): Map<string, string> {
  const out = new Map<string, string>();
  let text = "";
  try {
    text = readFileSync(waiverFile(cwd), "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const w = JSON.parse(line) as Waiver;
      if (w.task !== task.started || typeof w.check !== "string" || !CHECK_NAME.test(w.check) || typeof w.reason !== "string") continue;
      const { sig, ...rest } = w;
      if (sameDigest(sig, keyedDigest(waiverPayload(rest), false))) out.set(w.check, w.reason);
    } catch {
      // A partial line: skip it.
    }
  }
  return out;
}

// verify.max_review_rounds (0 = no cap).
export const maxReviewRounds = (config: Table): number => Number(((config.verify ?? {}) as { max_review_rounds?: number }).max_review_rounds ?? 0);

// saw task reopen: the owner grants a capped check more rounds on one task. Signed like a
// waiver; owner only (ownerTerminal), and the guard denies the command to the agent.
const roundsFile = (cwd: string): string => join(cwd, ".saw", "review-rounds.jsonl");
const roundsPayload = (g: { at: string; task: string; check: string; n: number }): string => JSON.stringify(["rounds", g.at, g.task, g.check, g.n]);

export function grantRounds(cwd: string, task: Task, check: string | string[], n: number, ctx = { tty: !!process.stdin.isTTY, env: process.env as Record<string, string | undefined> }): void {
  const checks = Array.isArray(check) ? check : [check];
  if (ownerTerminal(ctx)) throw new Error(`only you can reopen a capped review: run \`saw task reopen ${checks.join(" ")}\` in your own terminal, outside Claude Code`);
  if (!checks.length) throw new Error("name at least one check to reopen");
  // All checked before any is written, like waiveReviews.
  for (const c of checks) if (!CHECK_NAME.test(c)) throw new Error(`"${c}" is not a check name (e.g. ${REVIEW_CHECKS[0]})`);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("--rounds must be a whole number from 1 to 20");
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  for (const c of checks) {
    const record = { at: new Date().toISOString(), task: task.started, check: c, n };
    appendFileSync(roundsFile(cwd), JSON.stringify({ ...record, sig: keyedDigest(roundsPayload(record), true)! }) + "\n");
  }
}

// Rounds the owner granted on top of the cap for this check on this task (signature checked).
export function extraRounds(cwd: string, task: Task, check: string): number {
  let text = "";
  try {
    text = readFileSync(roundsFile(cwd), "utf8");
  } catch {
    return 0;
  }
  let extra = 0;
  // Each signed grant counts once: a copied line adds nothing.
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const g = JSON.parse(line) as { at: string; task: string; check: string; n: number; sig: string };
      if (g.task !== task.started || g.check !== check || !Number.isInteger(g.n) || g.n < 1 || g.n > 20) continue;
      if (seen.has(g.sig)) continue;
      if (sameDigest(g.sig, keyedDigest(roundsPayload(g), false))) {
        seen.add(g.sig);
        extra += g.n;
      }
    } catch {
      // A partial line: skip it.
    }
  }
  return extra;
}

// The cap for this check on this task: verify.max_review_rounds plus the owner's reopens (0 = no cap).
export function reviewCap(cwd: string, config: Table, task: Task, check: string): number {
  const cap = maxReviewRounds(config);
  return cap > 0 ? cap + extraRounds(cwd, task, check) : 0;
}

// The check has used its rounds without a pass, and the owner hasn't waived it.
export function capReached(cwd: string, config: Table, task: Task, check: string): boolean {
  const cap = reviewCap(cwd, config, task, check);
  if (cap <= 0 || waivedReviews(cwd, task).has(check)) return false;
  return signedVerdict(cwd, task, check) !== "pass" && reviewRounds(cwd, task, check).rounds >= cap;
}

// What the agent tells the owner at the cap: one question, two choices, and the owner's commands.
export function capQuestion(checks: string[], worktree: string): string {
  const list = checks.join(" ");
  const cd = `cd "${worktree}"; bun cli/src/main.ts`;
  return ` Stop here: launch no more reviewers for ${list} and don't commit. Ask the owner ONE question with two choices: "Run another round" (they run \`${cd} task reopen ${list}\` in their own PowerShell) or "Accept as verified, commit and push" (they run \`${cd} task waive ${list} --reason "<why>"\` in their own PowerShell, then you commit and push). Only the owner can reopen or waive.`;
}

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
  const now = treeHash(cwd);
  if (latest.tree === now) return latest.verdict;
  return cosmeticOnly(cwd, latest.tree, now) ? latest.verdict : "stale";
}

// Line endings and a leading BOM don't change what a reviewer read. Other whitespace can
// (markdown hard breaks, string literals, Makefiles), so it still counts as a change.
// Only CRLF folds: a lone CR isn't a line break to a shell.
// Blobs are read as latin1 (one char per byte), so the comparison is byte-exact: no
// UTF-8 decoding folds two different invalid bytes into the same U+FFFD.
const normalise = (s: string): string => s.replace(/^\xEF\xBB\xBF/, "").replace(/\r\n/g, "\n");

// True when two reviewed trees differ only cosmetically: the same files, each equal once
// normalised. Anything else (a file added or removed, a binary, too many files) is a change.
export function cosmeticOnly(cwd: string, from: string, to: string, maxFiles = 50): boolean {
  if (!from.startsWith("tree:") || !to.startsWith("tree:")) return false;
  const a = from.slice(5);
  const b = to.slice(5);
  const git = (args: string[]) => spawnSync("git", args, { cwd, encoding: "latin1", windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
  // --raw: ":<old mode> <new mode> <old sha> <new sha> <status>\t<path>".
  const diff = git(["diff-tree", "-r", "--no-renames", "--raw", a, b]);
  if (diff.status !== 0) return false;
  const lines = diff.stdout.split("\n").filter(Boolean);
  if (!lines.length || lines.length > maxFiles) return false;
  for (const line of lines) {
    const [meta, path] = line.split("\t");
    const [oldMode, newMode, , , status] = (meta ?? "").replace(/^:/, "").split(" ");
    // A mode change (say, made executable) is a real change.
    if (status !== "M" || !path || oldMode !== newMode) return false;
    const before = git(["cat-file", "blob", `${a}:${path}`]);
    const after = git(["cat-file", "blob", `${b}:${path}`]);
    if (before.status !== 0 || after.status !== 0 || before.stdout.includes("\0") || after.stdout.includes("\0")) return false;
    if (normalise(before.stdout) !== normalise(after.stdout)) return false;
  }
  return true;
}

export interface Reviewers {
  checks: string[];
  skipped: { check: string; why: string }[];
}

export const SENSITIVE = /(^|\/)(auth|authn|authz|crypto|secrets?|security|oauth|session)([/._-]|$)|^\.github\/|(^|\/)\.gitlab-ci|(^|\/)ci\.ya?ml$/i;
export const DATA = /(^|\/)(migrations?|db|database|schema|models?|repositor(y|ies)|prisma|sql)([/._-]|$)|\.sql$/i;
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

// Reviewers in flight: SubagentStart adds one, its SubagentStop removes it (signed or
// not), so the Stop gate doesn't ask for a reviewer that is already running. A start
// with no stop after RUNNING_TTL_MS (a crashed session) no longer counts.
const RUNNING_TTL_MS = 30 * 60_000;
const runningFile = (cwd: string): string => join(cwd, ".saw", "reviewers-running.json");
const reviewerName = (agentType: unknown): string | undefined =>
  reviewerCheck(agentType) ? String(agentType).slice(String(agentType).lastIndexOf(":") + 1) : undefined;

function readRunning(cwd: string): Record<string, { agent: string; at: number }> {
  try {
    const v = JSON.parse(readFileSync(runningFile(cwd), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeRunning(cwd: string, running: Record<string, { agent: string; at: number }>): void {
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(runningFile(cwd), JSON.stringify(running) + "\n");
}

export function reviewerStarted(cwd: string, input: { agent_type?: unknown; agent_id?: unknown }, at = Date.now()): void {
  const agent = reviewerName(input.agent_type);
  if (!agent) return;
  const running = readRunning(cwd);
  running[typeof input.agent_id === "string" && input.agent_id ? input.agent_id : agent] = { agent, at };
  writeRunning(cwd, running);
}

export function reviewerStopped(cwd: string, input: { agent_type?: unknown; agent_id?: unknown }): void {
  const agent = reviewerName(input.agent_type);
  if (!agent || !existsSync(runningFile(cwd))) return;
  const running = readRunning(cwd);
  const id = typeof input.agent_id === "string" && input.agent_id ? input.agent_id : agent;
  delete running[id];
  writeRunning(cwd, running);
}

// The reviewer agents running now, by name, without duplicates.
export function runningReviewers(cwd: string, now = Date.now()): string[] {
  const fresh = Object.values(readRunning(cwd)).filter((r) => typeof r?.agent === "string" && typeof r.at === "number" && now - r.at >= 0 && now - r.at < RUNNING_TTL_MS);
  return [...new Set(fresh.map((r) => r.agent))];
}

// The reviewer agents whose check the status still needs (missing or failed), in selection order.
export function reviewersToRun(status: { missing: string[]; failed: string[]; reviewers?: Reviewers }): string[] {
  const agents = Object.fromEntries(Object.entries(REVIEWER_CHECKS).map(([agent, check]) => [check, agent]));
  return (status.reviewers?.checks ?? []).filter((c) => status.missing.includes(c) || status.failed.includes(c)).map((c) => agents[c]!);
}

// The Stop and guard wording for reviews under "signed": which agents to run, not saw task
// record. Reviewers already running are named as running, never as ones to start again.
export function reviewerAdvice(status: { missing: string[]; failed: string[]; reviewers?: Reviewers }, running: string[] = []): string {
  const needed = reviewersToRun(status);
  const toRun = needed.filter((a) => !running.includes(a));
  const waiting = needed.filter((a) => running.includes(a));
  const run = toRun.length
    ? ` Run the ${toRun.join(", ")} agent${toRun.length === 1 ? "" : "s"} on the diff: each one's SubagentStop hook signs its verdict, which is the only review evidence that counts.`
    : "";
  const wait = waiting.length ? ` ${waiting.join(", ")} ${waiting.length === 1 ? "is" : "are"} still running: wait for ${waiting.length === 1 ? "its" : "their"} verdict, don't start another.` : "";
  return run + wait;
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
  // bun's runner on named files: still no flags (--preload runs code).
  if (cmd === "bun" && args[0] === "test") return !args.slice(1).some((a) => a.startsWith("-"));
  // The project's own test script, by name; no --preload or other runner flags.
  if (cmd === "bun" || cmd === "npm" || cmd === "pnpm" || cmd === "yarn") return args[0] === "run" && /^test(:[\w-]+)?$/.test(args[1] ?? "") && !args.slice(2).some((a) => a.startsWith("-"));
  // sed can run commands (e) and write files (w): reviewers read with the Read tool instead.
  if (cmd === "find") return !args.some((a) => /^-(exec|ok|delete|fprint|fls)/.test(a));
  if (cmd === "rg") return !args.some((a) => /^--pre\b/.test(a));
  if (cmd === "trail" || cmd === "graft") return ["ask", "skeleton", "grep", "callers", "map", "status"].includes(args[0] ?? "");
  // Moving around changes nothing; the commands after it are checked on their own.
  if (cmd === "cd" || cmd === "pushd" || cmd === "popd") return true;
  // saw's read-only views; record, set, sync and the rest write state.
  if (cmd === "saw") return (args[0] === "run" && args[1] === "test" && args.length === 2) || (args[0] === "task" && args[1] === "status") || (args[0] === "config" && ["get", "show"].includes(args[1] ?? "")) || args[0] === "outline";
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
