// `saw init`: copy templates/project into a repo. Never overwrites silently:
// existing files are skipped, or backed up to <file>.bak with --force.

import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative } from "node:path";
import { readIfExists } from "./fs";
import { detectStack, fillAgentsCommands, hasCode, nextAdrNumber, readStackFacts, stackAdr, type StackFacts } from "./start";

// saw init --workspace: the git repos directly under dir that have no workflow.toml yet.
// Only a .git directory counts: a .git file is a worktree or submodule, which belongs to
// another repo and is never touched. Not recursive. Sorted, so the plan is stable.
export function workspaceRepos(dir: string): { todo: string[]; skipped: { path: string; why: string }[] } {
  const todo: string[] = [];
  const skipped: { path: string; why: string }[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    try {
      // lstat: a symlinked child points outside the workspace; leave it alone.
      if (!lstatSync(path).isDirectory()) continue;
      const git = join(path, ".git");
      if (!existsSync(git)) continue;
      if (!statSync(git).isDirectory()) skipped.push({ path, why: "worktree or submodule (.git is a file)" });
      else if (existsSync(join(path, "workflow.toml"))) skipped.push({ path, why: "already has workflow.toml" });
      else todo.push(path);
    } catch {
      // Unreadable entry (permissions, a race): leave it alone.
    }
  }
  return { todo, skipped };
}

export interface InitReport {
  installed: string[];
  skipped: string[];
  backedUp: string[];
  changed: string[];
}

export const TEMPLATE_DIR = join(import.meta.dir, "..", "..", "templates", "project");
// What a saw project never commits: its state, your own layers and the code-map caches.
// workflow.toml, docs/, .trail/learnings/ and .github/ are committed.
export const GITIGNORE_ENTRIES = [".saw/", "workflow.local.toml", ".claude/settings.local.json", "graft/", ".trail/cache/"];

// An entry already ignored under another spelling (/x, x, x/, /x/) counts.
const spellings = (entry: string): string[] => {
  const bare = entry.replace(/\/$/, "");
  return [bare, `/${bare}`, `${bare}/`, `/${bare}/`];
};

// Adds the missing GITIGNORE_ENTRIES to <target>/.gitignore. Returns what it added
// (or would add, on a dry run). Run by init, doctor --fix and task start.
export function ensureGitignore(target: string, opts: { dryRun?: boolean } = {}): string[] {
  const gitignore = join(target, ".gitignore");
  const current = readIfExists(gitignore) ?? "";
  const lines = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = GITIGNORE_ENTRIES.filter((entry) => !spellings(entry).some((s) => lines.has(s)));
  if (missing.length && !opts.dryRun) {
    const sep = current && !current.endsWith("\n") ? "\n" : "";
    writeFileSync(gitignore, current + sep + missing.join("\n") + "\n");
  }
  return missing;
}

// .saw files git already tracks (ignoring them doesn't untrack them).
export function trackedSaw(target: string): string[] {
  const r = spawnSync("git", ["ls-files", "--", ".saw"], { cwd: target, encoding: "utf8", timeout: 15000 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

function walk(dir: string): string[] {
  // Sorted: readdir order differs by filesystem (APFS isn't alphabetical).
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

export function init(target: string, opts: { dryRun?: boolean; force?: boolean; templates?: string } = {}): InitReport {
  const templates = opts.templates ?? TEMPLATE_DIR;
  const report: InitReport = { installed: [], skipped: [], backedUp: [], changed: [] };

  for (const source of walk(templates)) {
    const rel = relative(templates, source).replaceAll("\\", "/");
    const dest = join(target, rel);
    if (existsSync(dest)) {
      if (readFileSync(dest, "utf8") === readFileSync(source, "utf8")) {
        report.skipped.push(rel);
        continue;
      }
      if (!opts.force) {
        report.skipped.push(`${rel} (exists; --force backs it up and replaces it)`);
        continue;
      }
      report.backedUp.push(`${rel} -> ${rel}.bak`);
      if (!opts.dryRun) copyFileSync(dest, `${dest}.bak`);
    }
    report.installed.push(rel);
    if (!opts.dryRun) {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(source, dest);
      recordInstalled(target, rel, readFileSync(source, "utf8"));
    }
  }

  const missing = ensureGitignore(target, opts);
  if (missing.length) report.changed.push(`.gitignore (+ ${missing.join(", ")})`);
  return report;
}

// What init installed, as content hashes, so uninstall and upgrade can tell a
// file the user edited from one still as installed.
const MANIFEST = join(".saw", "installed.json");
const hash = (text: string): string => new Bun.CryptoHasher("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

function readManifest(target: string): Record<string, string> {
  const path = join(target, MANIFEST);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
}

export function recordInstalled(target: string, rel: string, text: string): void {
  const m = readManifest(target);
  m[rel] = hash(text);
  mkdirSync(join(target, ".saw"), { recursive: true });
  writeFileSync(join(target, MANIFEST), JSON.stringify(m, null, 2) + "\n");
}

// Unedited: matches what init installed, or the current template.
export function unedited(target: string, rel: string, templates: string): boolean {
  const dest = join(target, rel);
  if (!existsSync(dest)) return false;
  const h = hash(readFileSync(dest, "utf8"));
  const source = join(templates, rel);
  return h === readManifest(target)[rel] || (existsSync(source) && h === hash(readFileSync(source, "utf8")));
}

export interface ChangeReport {
  done: string[];
  kept: string[];
}

// `saw uninstall`: removes template files the user hasn't edited; edited ones stay.
export function uninstall(target: string, opts: { dryRun?: boolean; templates?: string } = {}): ChangeReport {
  const templates = opts.templates ?? TEMPLATE_DIR;
  const rels = new Set([...Object.keys(readManifest(target)), ...walk(templates).map((s) => relative(templates, s).replaceAll("\\", "/"))]);
  const report: ChangeReport = { done: [], kept: [] };
  for (const rel of [...rels].sort()) {
    // The manifest is a local file; never let an entry reach outside the project.
    if (rel.split("/").includes("..") || isAbsolute(rel) || !existsSync(join(target, rel))) continue;
    if (!unedited(target, rel, templates)) {
      report.kept.push(rel);
      continue;
    }
    report.done.push(rel);
    if (!opts.dryRun) rmSync(join(target, rel));
  }
  if (!opts.dryRun) rmSync(join(target, MANIFEST), { force: true });
  return report;
}

// `saw init --upgrade`: brings unedited files up to the current template and
// adds new ones; edited files are listed and left alone.
export function upgrade(target: string, opts: { dryRun?: boolean; templates?: string } = {}): ChangeReport {
  const templates = opts.templates ?? TEMPLATE_DIR;
  const report: ChangeReport = { done: [], kept: [] };
  for (const source of walk(templates)) {
    const rel = relative(templates, source).replaceAll("\\", "/");
    const dest = join(target, rel);
    const text = readFileSync(source, "utf8");
    const existing = readIfExists(dest);
    if (existing !== undefined && hash(existing) === hash(text)) continue;
    // The settings file is the project's own once created; upgrade never replaces it.
    if (rel === "workflow.toml" && existing !== undefined) continue;
    if (existing !== undefined && !unedited(target, rel, templates)) {
      report.kept.push(rel);
      continue;
    }
    report.done.push(rel);
    if (!opts.dryRun) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
      recordInstalled(target, rel, text);
    }
  }
  return report;
}

// Default checks.dep_audit from the lockfiles present; undefined when none match.
const AUDITS: [string, string][] = [
  ["bun.lock", "bun audit"],
  ["bun.lockb", "bun audit"],
  ["package-lock.json", "npm audit --audit-level=high"],
  ["pnpm-lock.yaml", "pnpm audit --audit-level high"],
  ["yarn.lock", "yarn npm audit"],
  ["composer.lock", "composer audit"],
  ["requirements.txt", "pip-audit -r requirements.txt"],
  ["poetry.lock", "pip-audit"],
  ["Cargo.lock", "cargo audit"],
  ["go.sum", "govulncheck ./..."],
];

export function depAuditFor(target: string): string | undefined {
  const found = [...new Set(AUDITS.filter(([f]) => existsSync(join(target, f))).map(([, cmd]) => cmd))];
  return found.length ? found.join(" && ") : undefined;
}

// project.type from the manifests in the repo (the root and two levels down),
// so the template's "web" isn't kept for an API or infra repo. A server
// framework wins over a frontend one: a backend + frontend repo is an api.
const TYPE_HINTS: [RegExp, string][] = [
  [/\b(fastapi|flask|django|starlette|express|fastify|hono|koa|@nestjs\/core|laravel\/framework|gin-gonic|actix-web|axum)\b/, "api"],
  [/\b(next|react|vue|svelte|vite|nuxt|astro|@angular\/core)\b/, "web"],
];
const MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "composer.json", "go.mod", "Cargo.toml"];
const SKIP_DIRS = new Set(["node_modules", ".git", "vendor", "dist", "build", ".venv", "target"]);

export function guessType(target: string): { type: string; from: string } | undefined {
  const manifests: string[] = [];
  let tf = "";
  const walk = (dir: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(join(target, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < 2 && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(rel, depth + 1);
      } else if (MANIFESTS.includes(e.name)) manifests.push(rel);
      else if (!tf && e.name.endsWith(".tf")) tf = rel;
    }
  };
  walk("", 0);
  for (const [re, type] of TYPE_HINTS) {
    const hit = manifests.find((m) => re.test(readFileSync(join(target, m), "utf8")));
    if (hit) return { type, from: hit };
  }
  const root = manifests.find((m) => m === "package.json");
  if (root && /"bin"\s*:/.test(readFileSync(join(target, root), "utf8"))) return { type: "cli", from: root };
  if (tf && manifests.length === 0) return { type: "infra", from: tf };
  return undefined;
}

// Plan 15 Part I: the mechanical checks a fresh workflow.toml gets, from package.json's
// scripts. Every required one with no command is listed in verify.allow_unconfigured,
// so a first task isn't Not verified, with the hint to set it up.
const SCRIPT_CHECKS: [string, string[]][] = [
  ["test", ["test"]],
  ["lint", ["lint"]],
  ["typecheck", ["typecheck", "type-check", "tsc", "check-types"]],
  ["format", ["format:check", "format", "fmt"]],
];
// Required by the standard and critical tiers, and recorded by saw run (not judgement checks).
const MECHANICAL = ["format", "lint", "typecheck", "test", "e2e", "dep_audit"];

export function detectChecks(target: string): Record<string, string> {
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return {};
  }
  const runner = existsSync(join(target, "pnpm-lock.yaml")) ? "pnpm run" : existsSync(join(target, "yarn.lock")) ? "yarn run" : existsSync(join(target, "package-lock.json")) ? "npm run" : "bun run";
  const out: Record<string, string> = {};
  for (const [check, names] of SCRIPT_CHECKS) {
    const name = names.find((n) => typeof scripts[n] === "string");
    if (name) out[check] = `${runner} ${name}`;
  }
  return out;
}

export interface ProjectSetup {
  report: InitReport;
  // checks.dep_audit added from the lockfiles found.
  audit?: string;
  // project.type guessed from the files found (none when --type was given).
  guessed?: { type: string; from: string };
  // --type was given but workflow.toml already existed, so it was not applied.
  typeIgnored: boolean;
  // 12.6: the repo already had code, so the interview is skipped. What was detected, the
  // stack ADR written for it (none when an ADR already records a stack) and the AGENTS.md
  // command lines filled in.
  existing?: { facts: StackFacts; adr?: string; agents: string[] };
}

// Everything `saw init` does to a folder, without printing: the templates, then, for a new
// workflow.toml, the dep_audit check and the project type. `saw init`, `saw projects add
// --setup` and the dashboard's Set up button all come through here.
export function initProject(target: string, opts: { dryRun?: boolean; force?: boolean; type?: string } = {}): ProjectSetup {
  const report = init(target, { dryRun: opts.dryRun, force: opts.force });
  const fresh = report.installed.includes("workflow.toml");
  const path = join(target, "workflow.toml");
  const audit = fresh ? depAuditFor(target) : undefined;
  const checks = fresh ? detectChecks(target) : {};
  if (audit) report.changed.push(`workflow.toml (checks.dep_audit = "${audit}")`);
  for (const [k, v] of Object.entries(checks)) report.changed.push(`workflow.toml (checks.${k} = "${v}")`);
  const unconfigured = MECHANICAL.filter((c) => !checks[c] && !(c === "dep_audit" && audit));
  if (fresh && !opts.dryRun) {
    const lines = Object.entries(checks).map(([k, v]) => `${k} = ${JSON.stringify(v)}   # from package.json's scripts, found by saw init`);
    if (audit) lines.push(`dep_audit = ${JSON.stringify(audit)}   # from the lockfiles found by saw init`);
    const block = (lines.length ? `\n[checks]\n${lines.join("\n")}\n` : "") +
      `\n[verify]\n# No command found for these yet, so they don't hold a task. Run /setup-tests-and-workflows\n# to set them up, then take them out of this list.\nallow_unconfigured = ${JSON.stringify(unconfigured)}\n`;
    appendFileSync(path, block);
    recordInstalled(target, "workflow.toml", readFileSync(path, "utf8"));
  }
  const guessed = opts.type === undefined && fresh ? guessType(target) : undefined;
  const chosen = opts.type ?? guessed?.type;
  const typeIgnored = opts.type !== undefined && !fresh;
  if (!typeIgnored && chosen && !opts.dryRun) {
    writeFileSync(path, readFileSync(path, "utf8").replace(/^type = "\w+"/m, `type = "${chosen}"`));
    recordInstalled(target, "workflow.toml", readFileSync(path, "utf8"));
  }
  const existing = fresh && hasCode(target) ? adoptExisting(target, chosen, report, !!opts.dryRun) : undefined;
  return { report, audit, guessed, typeIgnored, existing };
}

// 12.6: a repo with code skips the interview's detectable questions. Its stack becomes an
// ADR (plan 12 reads the stack: block) and AGENTS.md gets the commands package.json names.
function adoptExisting(target: string, type: string | undefined, report: InitReport, dryRun: boolean): ProjectSetup["existing"] {
  const { facts, from } = detectStack(target, type);
  const out: NonNullable<ProjectSetup["existing"]> = { facts, agents: [] };
  if (Object.keys(facts).length && !Object.keys(readStackFacts(target)).length) {
    const n = nextAdrNumber(target);
    out.adr = `docs/decisions/${n}-stack.md`;
    report.changed.push(`${out.adr} (stack detected from the code)`);
    if (!dryRun) {
      mkdirSync(join(target, "docs", "decisions"), { recursive: true });
      writeFileSync(join(target, out.adr), stackAdr(n, facts, from, new Date().toISOString().slice(0, 10)));
    }
  }
  if (!dryRun && report.installed.includes("AGENTS.md")) {
    out.agents = fillAgentsCommands(target, facts.package_manager);
    if (out.agents.length) report.changed.push(`AGENTS.md (commands: ${out.agents.join(", ")})`);
  }
  return out;
}
