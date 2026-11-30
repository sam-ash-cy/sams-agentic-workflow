// `saw start` (plan 14 WP12.2, 12.6): the start of a project's lifecycle. The CLI can't
// interview anyone, so it detects what the repo already says (stack facts), prints the
// architecture interview for the agent to run one question at a time, and opens the
// foundation task. The interview's outputs (ADRs, the roadmap) are checked by roadmap.ts.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The stack facts plan 12 reads (an ADR's front matter `stack:` block). Keys are fixed so
// `saw ci plan` can rely on them; a value is a short lowercase name.
export const STACK_KEYS = ["type", "language", "package_manager", "framework", "test", "ui", "data", "auth", "deploy"] as const;
export type StackFacts = Partial<Record<(typeof STACK_KEYS)[number], string>>;

const SKIP = new Set(["node_modules", ".git", "vendor", "dist", "build", ".venv", "target", "docs", "templates", ".saw", ".claude", ".github", ".trail", "graft"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|py|go|rs|php|rb|java|kt|swift|cs|vue|svelte)$/;
const MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "composer.json", "go.mod", "Cargo.toml", "Gemfile"];

// Whether the repo already has code (12.6): a manifest at the root, or a source file in the
// top two levels outside docs and tooling. saw's own templates don't count.
export function hasCode(cwd: string): boolean {
  if (MANIFESTS.some((m) => existsSync(join(cwd, m)))) return true;
  const walk = (dir: string, depth: number): boolean => {
    let entries;
    try {
      entries = readdirSync(join(cwd, dir), { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      if (e.isFile() && SOURCE.test(e.name)) return true;
      if (e.isDirectory() && depth < 2 && !SKIP.has(e.name) && !e.name.startsWith(".") && walk(join(dir, e.name), depth + 1)) return true;
    }
    return false;
  };
  return walk("", 0);
}

// First match wins: the order puts the more specific name first (next before react).
const FRAMEWORKS: [RegExp, string][] = [
  [/"next"/, "next"], [/"nuxt"/, "nuxt"], [/"astro"/, "astro"], [/"@sveltejs\/kit"/, "sveltekit"], [/"svelte"/, "svelte"],
  [/"vue"/, "vue"], [/"@angular\/core"/, "angular"], [/"react"/, "react"], [/"@nestjs\/core"/, "nestjs"], [/"hono"/, "hono"],
  [/"fastify"/, "fastify"], [/"express"/, "express"], [/\bfastapi\b/i, "fastapi"], [/\bdjango\b/i, "django"], [/\bflask\b/i, "flask"],
  [/laravel\/framework/, "laravel"], [/gin-gonic/, "gin"], [/\baxum\b/, "axum"], [/actix-web/, "actix"],
];
const UI_FRAMEWORKS = new Set(["next", "nuxt", "astro", "sveltekit", "svelte", "vue", "angular", "react"]);
const TESTS: [RegExp, string][] = [[/"vitest"/, "vitest"], [/"jest"/, "jest"], [/\bpytest\b/, "pytest"], [/phpunit/, "phpunit"]];
const DATA: [RegExp, string][] = [
  [/"(pg|postgres|@neondatabase\/serverless)"|psycopg|asyncpg/, "postgres"], [/"mysql2?"|pymysql|mysqlclient/, "mysql"],
  [/"better-sqlite3"|"@libsql\/client"|bun:sqlite|sqlite3/, "sqlite"], [/"mongoose"|"mongodb"|pymongo/, "mongodb"], [/"(redis|ioredis)"/, "redis"],
  [/"prisma"|"@prisma\/client"/, "prisma"], [/"drizzle-orm"/, "drizzle"], [/sqlalchemy/i, "sqlalchemy"],
];
const AUTH: [RegExp, string][] = [
  [/"next-auth"|"@auth\//, "authjs"], [/"better-auth"/, "better-auth"], [/"lucia"/, "lucia"], [/"@clerk\//, "clerk"],
  [/"@supabase\/supabase-js"/, "supabase"], [/"passport"/, "passport"], [/laravel\/(sanctum|passport|breeze)/, "laravel"],
];
const DEPLOY: [string, string][] = [["wrangler.toml", "cloudflare"], ["wrangler.jsonc", "cloudflare"], ["fly.toml", "fly"], ["vercel.json", "vercel"], ["netlify.toml", "netlify"], ["serverless.yml", "aws-lambda"], ["Dockerfile", "docker"]];
const PMS: [string, string][] = [["bun.lock", "bun"], ["bun.lockb", "bun"], ["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["package-lock.json", "npm"], ["uv.lock", "uv"], ["poetry.lock", "poetry"], ["composer.lock", "composer"], ["go.sum", "go"], ["Cargo.lock", "cargo"]];

const read = (cwd: string, f: string): string => {
  try {
    return readFileSync(join(cwd, f), "utf8");
  } catch {
    return "";
  }
};
const firstHit = (text: string, table: [RegExp, string][]): string | undefined => table.find(([re]) => re.test(text))?.[1];

// What the repo's root manifests and config files say about its stack, and the file each
// fact came from. Only what it finds: no guesses for the rest (the interview asks).
export function detectStack(cwd: string, type?: string): { facts: StackFacts; from: Record<string, string> } {
  const facts: StackFacts = {};
  const from: Record<string, string> = {};
  const set = (k: keyof StackFacts, v: string | undefined, f: string): void => {
    if (v && !facts[k]) {
      facts[k] = v;
      from[k] = f;
    }
  };
  if (type) set("type", type, "project files");
  const manifest = MANIFESTS.find((m) => existsSync(join(cwd, m)));
  // package.json counts only its dependencies, not keywords, scripts or peers.
  const pkgText = read(cwd, "package.json");
  let deps = "";
  try {
    const pkg = JSON.parse(pkgText || "{}") as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).map((k) => JSON.stringify(k)).join("\n");
  } catch {
    // Unreadable package.json: no dependency facts from it.
  }
  const text = [deps, ...MANIFESTS.filter((m) => m !== "package.json").map((m) => read(cwd, m))].join("\n");
  if (manifest) {
    const lang: Record<string, string> = { "package.json": existsSync(join(cwd, "tsconfig.json")) ? "typescript" : "javascript", "pyproject.toml": "python", "requirements.txt": "python", "composer.json": "php", "go.mod": "go", "Cargo.toml": "rust", Gemfile: "ruby" };
    set("language", lang[manifest], manifest);
  }
  const pm = PMS.find(([f]) => existsSync(join(cwd, f)));
  if (pm) set("package_manager", pm[1], pm[0]);
  set("framework", firstHit(text, FRAMEWORKS), manifest ?? "");
  let test = firstHit(text, TESTS);
  if (!test && facts.package_manager === "bun" && /"test"\s*:\s*"bun test/.test(pkgText)) test = "bun";
  if (/"@playwright\/test"/.test(text)) test = test ? `${test}+playwright` : "playwright";
  set("test", test, manifest ?? "");
  if (facts.framework) set("ui", UI_FRAMEWORKS.has(facts.framework) ? "yes" : "no", manifest ?? "");
  else if (existsSync(join(cwd, "index.html"))) set("ui", "yes", "index.html");
  set("data", firstHit(text, DATA), manifest ?? "");
  set("auth", firstHit(text, AUTH), manifest ?? "");
  const dep = DEPLOY.find(([f]) => existsSync(join(cwd, f)));
  if (dep) set("deploy", dep[1], dep[0]);
  return { facts, from };
}

// The stack facts the project's ADRs record (front matter `stack:` block), later ADRs
// winning. This is plan 12's input for `saw ci plan`.
export function readStackFacts(cwd: string): StackFacts {
  const dir = join(cwd, "docs", "decisions");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^\d{4}-.*\.md$/.test(n)).sort();
  } catch {
    return {};
  }
  const out: StackFacts = {};
  for (const n of names) Object.assign(out, stackBlock(read(dir, n)));
  return out;
}

export function stackBlock(text: string): StackFacts {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!fm) return {};
  const out: StackFacts = {};
  let inStack = false;
  for (const line of fm.split(/\r?\n/)) {
    if (/^stack:\s*$/.test(line)) inStack = true;
    else if (inStack && /^\s+\w+:/.test(line)) {
      const m = /^\s+(\w+):\s*"?([^"#]*?)"?\s*(#.*)?$/.exec(line);
      if (m && (STACK_KEYS as readonly string[]).includes(m[1]) && m[2]) out[m[1] as keyof StackFacts] = m[2];
    } else if (!/^\s/.test(line)) inStack = false;
  }
  return out;
}

// The next free ADR number in docs/decisions/ (0000 is the template).
export function nextAdrNumber(cwd: string): string {
  let max = 0;
  try {
    for (const n of readdirSync(join(cwd, "docs", "decisions"))) {
      const m = /^(\d{4})-/.exec(n);
      if (m) max = Math.max(max, Number(m[1]));
    }
  } catch {
    // No decisions folder yet: 0001.
  }
  return String(max + 1).padStart(4, "0");
}

// An ADR recording the stack, with the facts in front matter for plan 12.
export function stackAdr(number: string, facts: StackFacts, from: Record<string, string>, date: string): string {
  const keys = STACK_KEYS.filter((k) => facts[k]);
  const sources = [...new Set(keys.map((k) => from[k]).filter(Boolean))];
  return [
    "---",
    "status: accepted",
    `date: ${date}`,
    "tags: [decision, stack]",
    "stack:",
    ...keys.map((k) => `  ${k}: ${facts[k]}`),
    "---",
    `# ${number}: Stack`,
    "",
    "## Context",
    `Detected by saw from the code already in the repo (${sources.join(", ") || "project files"}). Correct any line that is wrong; \`saw ci plan\` and the feature specs read the \`stack:\` block above.`,
    "",
    "## Decision",
    ...keys.map((k) => `- ${k}: ${facts[k]}`),
    "",
    "## Consequences",
    "A change of stack is a new ADR that supersedes this one.",
    "",
  ].join("\n");
}

export interface Question {
  id: string;
  ask: string;
  recommend: string;
}

// Default recommendations by project type. A recommendation is a starting point the owner
// can overrule; they follow the owner's global rules (Bun, small and boring first).
const FRAMEWORK_FOR: Record<string, string> = { web: "Vite + React on Bun", api: "Hono on Bun", cli: "none: plain TypeScript on Bun", lib: "none: plain TypeScript", infra: "none" };

// The architecture interview, in order. Questions whose answer was detected are left out
// (12.6) and listed as known instead. goal and constraints are always asked: no file says them.
export function interview(facts: StackFacts, existing: boolean): { ask: Question[]; known: string[] } {
  const type = facts.type ?? "web";
  const all: (Question & { fact?: keyof StackFacts; newOnly?: boolean })[] = [
    { id: "goal", ask: existing ? "What should the project do next, and what does done look like for that?" : "What does it do, for whom, and what is the first release?", recommend: "One sentence each. The first release is the smallest thing a real user would notice." },
    { id: "users", ask: "Who uses it, and how many at first?", recommend: "One kind of user to start; size for 10x today, not 1000x.", newOnly: true },
    { id: "type", fact: "type", ask: "What kind of project is it: web, api, cli, lib or infra?", recommend: "web, unless nobody will look at it in a browser." },
    { id: "language", fact: "language", ask: "Language and runtime?", recommend: "TypeScript on Bun." },
    { id: "framework", fact: "framework", ask: "Framework?", recommend: FRAMEWORK_FOR[type] ?? "the smallest one that fits." },
    { id: "data", fact: "data", ask: "Where does data live?", recommend: "SQLite (bun:sqlite) until you need many writers, then Postgres. None if it stores nothing." },
    { id: "auth", fact: "auth", ask: "Who must sign in, and how?", recommend: "No sign-in until a feature needs it, then a hosted provider. Auth work runs at critical tier." },
    { id: "ui", fact: "ui", ask: "Is there a UI? If so, who looks at it and how should it feel?", recommend: type === "web" ? "Yes: run the design playbook for 2-3 directions before the first screen." : "No." },
    { id: "test", fact: "test", ask: "How is it tested?", recommend: "bun test for units, Playwright once there's a UI." },
    { id: "deploy", fact: "deploy", ask: "Where does it run?", recommend: "Decide at the first deploy feature; until then it runs locally." },
    { id: "constraints", ask: "Deadlines, budget, compliance (GDPR, PCI), or tech you must or must not use?", recommend: "None recorded unless you name one." },
  ];
  const ask: Question[] = [];
  const known: string[] = [];
  for (const q of all) {
    if (q.newOnly && existing) continue;
    if (q.fact && facts[q.fact]) known.push(`${q.id}=${facts[q.fact]}`);
    else ask.push({ id: q.id, ask: q.ask, recommend: q.recommend });
  }
  return { ask, known };
}

// What `saw start` prints: the interview and what it must produce.
export function startBrief(existing: boolean, q: { ask: Question[]; known: string[] }, roadmap: string): string[] {
  return [
    existing ? `existing code: the interview skips what the repo already says (${q.known.join(", ") || "nothing detected"})` : "new project: the full architecture interview",
    "interview: ask ONE question at a time, give the recommendation and why, wait for the answer:",
    ...q.ask.map((x, i) => `  ${i + 1}. [${x.id}] ${x.ask}  recommend: ${x.recommend}`),
    "outputs:",
    "  - each settled choice: an ADR in docs/decisions/ (from 0000-template.md); the stack goes in an ADR's front matter `stack:` block",
    "  - a UI: the design playbook (2-3 directions, one picked, tokens, an ADR)",
    `  - ${roadmap}: features of about one hour each, then saw roadmap check`,
    "stop: the owner approves once, with saw roadmap approve in their own terminal. Then saw next builds feature by feature.",
  ];
}

// AGENTS.md's Commands lines from package.json scripts (12.6), only where the template's
// line is still blank. Rules stay for the owner to write by hand.
export function fillAgentsCommands(cwd: string, pm: string | undefined): string[] {
  const path = join(cwd, "AGENTS.md");
  let agents = read(cwd, "AGENTS.md");
  let scripts: Record<string, string> = {};
  try {
    scripts = (JSON.parse(read(cwd, "package.json") || "{}") as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return [];
  }
  const runner = pm === "bun" || !pm ? "bun" : pm;
  const pick = (...names: string[]): string | undefined => names.find((n) => scripts[n]);
  const lines: [string, string | undefined][] = [
    ["Install", Object.keys(scripts).length || existsSync(join(cwd, "package.json")) ? `${runner} install` : undefined],
    ["Test (one file / all)", pick("test") && `${runner} run test`],
    ["Lint and format", [pick("lint"), pick("format", "fmt")].filter(Boolean).map((n) => `${runner} run ${n}`).join(" · ") || undefined],
    ["Run locally", pick("dev", "start") && `${runner} run ${pick("dev", "start")}`],
  ];
  const filled: string[] = [];
  for (const [label, cmd] of lines) {
    if (!cmd) continue;
    const blank = new RegExp(`^- ${label.replace(/[\\()/]/g, "\\$&")}:\\s*$`, "m");
    if (!blank.test(agents)) continue;
    agents = agents.replace(blank, `- ${label}: \`${cmd}\``);
    filled.push(label);
  }
  if (filled.length) writeFileSync(path, agents);
  return filled;
}
