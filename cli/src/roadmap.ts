// The roadmap and the feature spec (plan 14 WP12.2-12.4). docs/plans/roadmap.md lists
// features of about one hour each, in the queue format plan.ts parses. The owner approves
// it once, from their own terminal; `saw next` then picks the next item, writes its spec
// (docs/features/<slug>.md, the done contract) and opens a task for it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "./defaults";
import { cycles, parsePlanItems, TIERS, type PlanItem } from "./plan";
import { keyedDigest, sameDigest } from "./review-session";
import { ownerTerminal } from "./signed-review";
import type { StackFacts } from "./start";

export const ROADMAP = "docs/plans/roadmap.md";
export const FEATURES_DIR = "docs/features";
export const ITEM_STATUSES = ["todo", "doing", "done", "dropped"];
// Bigger than this is probably more than an hour of work (the research's success cliff).
export const MAX_ACCEPT = 5;
const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;

export function roadmapSkeleton(): string {
  return [
    "---",
    "tags: [plans, roadmap]",
    "---",
    "# Roadmap",
    "",
    "<!-- One feature per item, about one hour each, in build order. saw next takes the first",
    "     todo item whose needs are done. Statuses: todo, doing, done, dropped. tier: trivial or",
    "     standard (bigger: split it). The owner approves with saw roadmap approve; any change",
    "     to an item's text, tier, needs or accept lines needs approving again.",
    "",
    "- [todo] project-skeleton: the app runs locally with one passing test",
    "  - tier: standard",
    "  - accept: <a check a person or a test can do>",
    "-->",
    "",
  ].join("\n");
}

export function readRoadmap(cwd: string): { text: string; items: PlanItem[] } | undefined {
  try {
    const text = readFileSync(join(cwd, ROADMAP), "utf8");
    // Items inside the skeleton's HTML comment are examples, not work.
    return { text, items: parsePlanItems(text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "))) };
  } catch {
    return undefined;
  }
}

// Problems that block approval and `saw next`, one line each.
export function roadmapProblems(items: PlanItem[]): string[] {
  const problems: string[] = [];
  if (!items.length) problems.push("no items: add features as - [todo] <slug>: <what it does>");
  const seen = new Set<string>();
  for (const it of items) {
    if (seen.has(it.slug)) problems.push(`duplicate slug: ${it.slug} (line ${it.line})`);
    seen.add(it.slug);
    if (!SLUG.test(it.slug)) problems.push(`${it.slug}: a slug is lowercase letters, digits and dashes (it names docs/features/<slug>.md)`);
    if (!ITEM_STATUSES.includes(it.status)) problems.push(`${it.slug}: unknown status [${it.status}] (one of ${ITEM_STATUSES.join(", ")})`);
    if (it.status === "done" || it.status === "dropped") continue;
    if (it.tier && !TIERS.includes(it.tier)) problems.push(`${it.slug}: unknown tier ${it.tier}`);
    if (!it.accept.length) problems.push(`${it.slug}: no accept line`);
  }
  for (const it of items) for (const n of it.needs) if (!seen.has(n)) problems.push(`${it.slug}: needs unknown slug ${n}`);
  for (const c of cycles(items)) problems.push(`dependency cycle: ${c.join(" -> ")}`);
  return problems;
}

// Items that look bigger than about an hour: worth splitting, but the owner decides.
export function sizeWarnings(items: PlanItem[]): string[] {
  return items
    .filter((it) => it.status === "todo" || it.status === "doing")
    .flatMap((it) => {
      if (it.tier === "complex" || it.tier === "critical") return [`${it.slug}: tier ${it.tier} is likely more than an hour; split it unless it's risk, not size`];
      if (it.accept.length > MAX_ACCEPT) return [`${it.slug}: ${it.accept.length} accept lines; more than ${MAX_ACCEPT} is likely more than an hour`];
      return [];
    });
}

// What the owner approves: every item's content, not its status, so moving an item through
// todo -> doing -> done never needs approving again, and any other change does.
export function roadmapDigest(items: PlanItem[]): string {
  const content = items.map((i) => [i.slug, i.text, i.tier ?? "", [...i.needs], [...i.accept], i.adr ?? ""]);
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(content)).digest("hex");
}

const approvalFile = (cwd: string): string => join(cwd, ".saw", "roadmap-approval.json");
const approvalPayload = (at: string, digest: string): string => JSON.stringify(["roadmap", at, digest]);

// Owner only (the same check as saw task waive): signs the roadmap's content with the
// machine's review key, so an agent editing the file or the record can't approve it.
export function approveRoadmap(cwd: string, ctx = { tty: !!process.stdin.isTTY, env: process.env as Record<string, string | undefined> }): { digest: string; warnings: string[] } {
  if (ownerTerminal(ctx)) throw new Error("only you can approve the roadmap: run `saw roadmap approve` in your own terminal, outside Claude Code");
  const rm = readRoadmap(cwd);
  if (!rm) throw new Error(`no ${ROADMAP}: run saw start first`);
  const problems = roadmapProblems(rm.items);
  if (problems.length) throw new Error(`fix the roadmap first:\n  ${problems.join("\n  ")}`);
  const at = new Date().toISOString();
  const digest = roadmapDigest(rm.items);
  mkdirSync(join(cwd, ".saw"), { recursive: true });
  writeFileSync(approvalFile(cwd), JSON.stringify({ at, digest, sig: keyedDigest(approvalPayload(at, digest), true) }, null, 2) + "\n");
  return { digest, warnings: sizeWarnings(rm.items) };
}

export type Approval = "approved" | "changed" | "none";
export function approval(cwd: string, items: PlanItem[]): Approval {
  try {
    const a = JSON.parse(readFileSync(approvalFile(cwd), "utf8")) as { at?: string; digest?: string; sig?: string };
    if (typeof a.at !== "string" || typeof a.digest !== "string" || !sameDigest(a.sig, keyedDigest(approvalPayload(a.at, a.digest), false))) return "none";
    return a.digest === roadmapDigest(items) ? "approved" : "changed";
  } catch {
    return "none";
  }
}

// The item to build: one already in progress, else the first todo whose needs are all
// done or dropped. Roadmap order is build order.
export function nextItem(items: PlanItem[]): PlanItem | undefined {
  const doing = items.find((i) => i.status === "doing");
  if (doing) return doing;
  const finished = new Set(items.filter((i) => i.status === "done" || i.status === "dropped").map((i) => i.slug));
  return items.find((i) => i.status === "todo" && i.needs.every((n) => finished.has(n)));
}

// Moves one item to a new status in place, keeping the rest of the file as it was.
export function setItemStatus(cwd: string, slug: string, status: string): boolean {
  const path = join(cwd, ROADMAP);
  const text = readFileSync(path, "utf8");
  // The slug ends at ":" or the line's end (list must not match list-v2), and an
  // example inside an HTML comment is never the item.
  const re = new RegExp(`^(\\s*[-*]\\s+\\[)\\w+(\\]\\s+${slug.replace(/[\\.-]/g, "\\$&")})(?=:|\\s|$)`);
  let comment = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const opens = line.includes("<!--");
    if (!comment && !opens && re.test(line)) {
      lines[i] = line.replace(re, `$1${status}$2`);
      writeFileSync(path, lines.join("\n"));
      return true;
    }
    if (opens) comment = true;
    if (line.includes("-->")) comment = false;
  }
  return false;
}

// Risk flags from the feature's words and the stack (auth, payments, data, PII, infra,
// destructive). Each names what it triggers; auth, payments and data raise the tier.
const RISKS: [RegExp, string, boolean][] = [
  [/\b(auth|authenticat\w*|authori[sz]\w*|log ?in|sign[ -]?(in|up)|passwords?|user permissions?|roles and permissions|oauth|sso|api keys?)\b/i, "auth: security review on; appsec-review before merge", true],
  [/\b(pay|payments?|paying|payouts?|billing|invoices?|stripe|checkout|subscriptions?|refunds?)\b/i, "payments: security review on; appsec-review before merge", true],
  [/\b(migrat\w*|schema)\b/i, "data: a migration needs a rollback plan; ask before running it", true],
  [/\bdatabase\b/i, "data: say which tables it reads and writes", false],
  [/\b(pii|personal data|email address|gdpr|phone number|address)\b/i, "PII: say what is stored, where, and for how long", false],
  [/\b(delete|purge|destroy|drop|wipe)\b/i, "destructive: confirm before running, prefer a soft delete", false],
  [/\b(deploy\w*|infrastructure|terraform|ci pipeline|github actions|dns|secrets?)\b/i, "infra: draft it for a human; never apply it", false],
];
export function riskFlags(text: string, stack: StackFacts = {}): { flags: string[]; raise: boolean } {
  const hits = RISKS.filter(([re]) => re.test(text));
  const flags = hits.map(([, f]) => f);
  if (stack.auth && !flags.some((f) => f.startsWith("auth")) && /\b(user|account|admin|profile)\b/i.test(text)) flags.push(`auth: the project uses ${stack.auth}; check access rules`);
  return { flags, raise: hits.some(([, , r]) => r) };
}

export interface SpecInput {
  slug: string;
  title: string;
  source: string;
  tier: string;
  accept: string[];
  adr?: string;
  date: string;
  stack?: StackFacts;
}

// The spec headings, shared with templates/project/docs/features/_template.md (a test keeps
// them in step). Reviewers check the diff against this contract.
export const SPEC_HEADINGS = ["## Done contract", "### Acceptance criteria", "### Files in scope", "### Tests", "### Docs to update", "### ADR needed?", "### Risk flags", "## What it does"];

export function renderSpec(s: SpecInput): string {
  const risk = riskFlags([s.title, ...s.accept].join("\n"), s.stack);
  const ui = s.stack?.ui === "yes";
  return [
    "---",
    "status: spec   # spec | building | shipped",
    `date: ${s.date}`,
    "tags: [feature]",
    `source: ${JSON.stringify(s.source)}`,
    `tier: ${s.tier}`,
    `decisions: [${s.adr ? JSON.stringify(s.adr) : ""}]`,
    "---",
    `# ${s.title}`,
    "",
    SPEC_HEADINGS[0],
    "",
    SPEC_HEADINGS[1],
    ...(s.accept.length ? s.accept.map((a) => `- [ ] ${a}`) : ["- [ ] <write at least one before any code>"]),
    "",
    SPEC_HEADINGS[2],
    "- <list the files before the first edit; a file outside this list is a scope change to note>",
    "",
    SPEC_HEADINGS[3],
    "- one failing test per acceptance criterion, written first",
    ...(ui ? ["- a Playwright check of the changed screen at mobile and desktop widths"] : []),
    "",
    SPEC_HEADINGS[4],
    `- ${FEATURES_DIR}/${s.slug}.md: fill in What it does, set status: shipped`,
    "- docs/reference/ if a command, setting or API changes",
    "",
    SPEC_HEADINGS[5],
    s.adr ? `yes: ${s.adr}` : "no, unless it adds a dependency, changes a schema or public API, or makes a hard-to-reverse choice",
    "",
    SPEC_HEADINGS[6],
    ...(risk.flags.length ? risk.flags.map((f) => `- ${f}`) : ["- none found"]),
    "",
    SPEC_HEADINGS[7],
    "",
    "<When it ships: what it does for the user, how to use it, its settings and its limits.>",
    "",
  ].join("\n");
}

// The tier a spec runs at: the item's (standard when unset), raised to critical by an auth,
// payments or data risk flag, as routing.critical_paths would for those files.
export function specTier(tier: string | undefined, accept: string[], title: string, stack?: StackFacts): string {
  return riskFlags([title, ...accept].join("\n"), stack).raise ? "critical" : tier && TIERS.includes(tier) ? tier : "standard";
}

// Writes the spec unless one exists (the owner or an earlier run may have edited it).
export function writeSpec(cwd: string, s: SpecInput): { path: string; created: boolean } {
  const path = `${FEATURES_DIR}/${s.slug}.md`;
  if (existsSync(join(cwd, path))) {
    const other = specSource(cwd, path);
    if (other !== undefined && other !== s.source) throw new Error(`${path} is the spec of ${other}, not ${s.source}: pick another --title`);
    return { path, created: false };
  }
  mkdirSync(join(cwd, FEATURES_DIR), { recursive: true });
  writeFileSync(join(cwd, path), renderSpec(s));
  return { path, created: true };
}

// The spec's front matter source (roadmap:<slug> or a ticket), or undefined without one.
export function specSource(cwd: string, path: string): string | undefined {
  try {
    const m = /^source:\s*(.*?)\s*(#.*)?$/m.exec(readFileSync(join(cwd, path), "utf8"));
    const raw = m?.[1] ?? "";
    const v = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
    return v || undefined;
  } catch {
    return undefined;
  }
}

// The acceptance criteria an existing spec lists (placeholders left out), or undefined when
// there is no spec or it lists none.
export function specAccept(cwd: string, path: string): string[] | undefined {
  let text: string;
  try {
    text = readFileSync(join(cwd, path), "utf8");
  } catch {
    return undefined;
  }
  const start = text.indexOf(SPEC_HEADINGS[1]);
  if (start < 0) return undefined;
  const out: string[] = [];
  for (const line of text.slice(start + SPEC_HEADINGS[1].length).split(/\r?\n/)) {
    if (/^#/.test(line)) break;
    const m = /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/.exec(line);
    if (m && !m[1].trim().startsWith("<")) out.push(m[1].trim());
  }
  return out.length ? out : undefined;
}

// Sets the spec's front matter status (spec -> building -> shipped).
export function setSpecStatus(cwd: string, path: string, status: string): void {
  try {
    const text = readFileSync(join(cwd, path), "utf8");
    writeFileSync(join(cwd, path), text.replace(/^status: \w+/m, `status: ${status}`));
  } catch {
    // No spec (deleted by hand): nothing to update.
  }
}

// A slug from a ticket reference or title: "ENG-123" -> "eng-123"; a URL's last part.
export function ticketSlug(ref: string, title?: string): string {
  const base = (title?.trim() || ref.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() || ref).toLowerCase();
  return base.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "ticket";
}

// Hook point for plan 14 WP3 (orchestrator mode): splitting a feature into sized units,
// each run by an implementer subagent that ends with a handoff file. Not built yet, so a
// feature runs as one unit in the current session. WP3 replaces this function's body and
// `saw next` prints whatever it returns.
export function unitPlan(_config: Table, _spec: string): { mode: "inline" | "units"; note: string } {
  return { mode: "inline", note: "one unit, this session (the unit dispatcher and handoffs, plan 14 WP3, aren't built yet)" };
}
