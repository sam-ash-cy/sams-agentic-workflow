// Plan 14 WP12.2-12.6: saw start, the roadmap and its owner approval, the feature spec
// (done contract), saw next, and saw init on a repo that already has code.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Table } from "../src/defaults";
import { initProject } from "../src/init";
import { approval, approveRoadmap, nextItem, setItemStatus, writeSpec, readRoadmap, renderSpec, riskFlags, roadmapProblems, sizeWarnings, SPEC_HEADINGS, specAccept, specTier, ticketSlug } from "../src/roadmap";
import { detectStack, hasCode, interview, readStackFacts, stackAdr, stackBlock } from "../src/start";
import { currentTask } from "../src/task";

const OWNER = { tty: true, env: {} };
const tmp = (): string => mkdtempSync(join(tmpdir(), "saw-life-"));
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

const ROADMAP = `---
tags: [plans]
---
# Roadmap

- [done] skeleton: app runs
  - tier: standard
  - accept: bun run dev serves /
- [todo] csv: CSV export
  - tier: standard
  - needs: list
  - accept: a CSV downloads
- [todo] list: list reports
  - tier: trivial
  - needs: skeleton
  - accept: GET /reports returns JSON
`;

test("a new repo has no code; a manifest or source file counts as code", () => {
  const dir = tmp();
  write(dir, "docs/index.md", "# docs");
  expect(hasCode(dir)).toBe(false);
  write(dir, "src/app.ts", "export {}");
  expect(hasCode(dir)).toBe(true);
});

test("detectStack reads the manifests and finds only what is there", () => {
  const dir = tmp();
  write(dir, "package.json", JSON.stringify({ scripts: { test: "bun test" }, dependencies: { next: "15", react: "19", pg: "8", "better-auth": "1" }, devDependencies: { "@playwright/test": "1" } }));
  write(dir, "tsconfig.json", "{}");
  write(dir, "bun.lock", "");
  write(dir, "fly.toml", "");
  const { facts, from } = detectStack(dir, "web");
  expect(facts).toEqual({ type: "web", language: "typescript", package_manager: "bun", framework: "next", test: "bun+playwright", ui: "yes", data: "postgres", auth: "better-auth", deploy: "fly" });
  expect(from.deploy).toBe("fly.toml");
  expect(detectStack(tmp()).facts).toEqual({});
});

test("the interview asks one thing per question, each with a recommendation, and skips what was detected", () => {
  const fresh = interview({}, false);
  expect(fresh.ask.map((q) => q.id)).toEqual(["goal", "users", "type", "language", "framework", "data", "auth", "ui", "test", "deploy", "constraints"]);
  expect(fresh.ask.every((q) => q.recommend.length > 0)).toBe(true);
  const existing = interview({ type: "api", language: "typescript", framework: "hono", test: "bun" }, true);
  expect(existing.ask.map((q) => q.id)).toEqual(["goal", "data", "auth", "ui", "deploy", "constraints"]);
  expect(existing.known).toContain("framework=hono");
});

test("the stack ADR round-trips through its front matter stack: block", () => {
  const adr = stackAdr("0003", { language: "go", data: "postgres" }, { language: "go.mod" }, "2026-11-30");
  expect(stackBlock(adr)).toEqual({ language: "go", data: "postgres" });
  const dir = tmp();
  write(dir, "docs/decisions/0001-stack.md", adr);
  write(dir, "docs/decisions/0002-db.md", "---\nstatus: accepted\nstack:\n  data: sqlite   # changed\n---\n# 0002");
  expect(readStackFacts(dir)).toEqual({ language: "go", data: "sqlite" });
});

test("saw init on a repo with code records the stack and fills AGENTS.md commands (12.6)", () => {
  const dir = tmp();
  write(dir, "package.json", JSON.stringify({ scripts: { test: "bun test", lint: "eslint .", dev: "vite" }, dependencies: { hono: "4" } }));
  write(dir, "bun.lock", "");
  const setup = initProject(dir);
  expect(setup.existing?.adr).toBe("docs/decisions/0001-stack.md");
  expect(readStackFacts(dir)).toMatchObject({ framework: "hono", package_manager: "bun", type: "api" });
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  expect(agents).toContain("- Test (one file / all): `bun run test`");
  expect(agents).toContain("- Run locally: `bun run dev`");
  // A new, empty repo gets neither: the interview asks.
  const fresh = tmp();
  expect(initProject(fresh).existing).toBeUndefined();
  expect(existsSync(join(fresh, "docs/decisions/0001-stack.md"))).toBe(false);
});

test("roadmap problems block, size warnings don't, and next honours needs", () => {
  const items = readRoadmap(Object.assign(tmp(), {}))?.items;
  expect(items).toBeUndefined();
  const dir = tmp();
  write(dir, "docs/plans/roadmap.md", ROADMAP);
  const rm = readRoadmap(dir)!;
  expect(roadmapProblems(rm.items)).toEqual([]);
  expect(nextItem(rm.items)?.slug).toBe("list");
  expect(roadmapProblems([{ ...rm.items[1], accept: [], needs: ["ghost"] }])).toEqual(["csv: no accept line", "csv: needs unknown slug ghost"]);
  expect(sizeWarnings([{ ...rm.items[1], tier: "complex" }])[0]).toContain("split it");
});

test("only the owner approves the roadmap, and any content change needs approving again", () => {
  const dir = tmp();
  write(dir, "docs/plans/roadmap.md", ROADMAP);
  expect(() => approveRoadmap(dir, { tty: true, env: { CLAUDECODE: "1" } })).toThrow(/your own terminal/);
  expect(approval(dir, readRoadmap(dir)!.items)).toBe("none");
  approveRoadmap(dir, OWNER);
  expect(approval(dir, readRoadmap(dir)!.items)).toBe("approved");
  // A status change keeps the approval; new content doesn't.
  write(dir, "docs/plans/roadmap.md", ROADMAP.replace("[todo] list", "[doing] list"));
  expect(approval(dir, readRoadmap(dir)!.items)).toBe("approved");
  write(dir, "docs/plans/roadmap.md", ROADMAP.replace("CSV export", "CSV and PDF export"));
  expect(approval(dir, readRoadmap(dir)!.items)).toBe("changed");
  // A hand-written approval record doesn't count.
  write(dir, ".saw/roadmap-approval.json", JSON.stringify({ at: "x", digest: "y", sig: "00" }));
  expect(approval(dir, readRoadmap(dir)!.items)).toBe("none");
});

test("the spec generator and the template share the done-contract headings", () => {
  const template = readFileSync(join(import.meta.dir, "..", "..", "templates", "project", "docs", "features", "_template.md"), "utf8");
  const spec = renderSpec({ slug: "csv", title: "CSV export", source: "roadmap:csv", tier: "standard", accept: ["a CSV downloads"], date: "2026-11-30", stack: { ui: "yes" } });
  for (const h of SPEC_HEADINGS) {
    expect(template).toContain(h);
    expect(spec).toContain(h);
  }
  expect(spec).toContain("- [ ] a CSV downloads");
  expect(spec).toContain("Playwright");
});

test("risk flags name what they trigger, and auth, payments and data raise the tier", () => {
  expect(riskFlags("Users sign in with a password").flags[0]).toMatch(/^auth:/);
  expect(specTier("standard", ["Stripe checkout works"], "Payments")).toBe("critical");
  expect(specTier("trivial", ["the table sorts by date"], "Sortable table")).toBe("trivial");
  expect(specTier(undefined, [], "Copy tweak")).toBe("standard");
  expect(ticketSlug("https://linear.app/x/issue/ENG-123/")).toBe("eng-123");
  expect(ticketSlug("ENG-9", "Export as CSV")).toBe("export-as-csv");
});

test("saw next refuses an unapproved roadmap, then writes the spec and opens the feature task", async () => {
  const { run } = await import("../src/main");
  const dir = tmp();
  write(dir, "workflow.toml", "");
  write(dir, "docs/plans/roadmap.md", ROADMAP);
  expect(run(["next"], dir)).toBe(1);
  approveRoadmap(dir, OWNER);
  expect(run(["next", "--dry-run"], dir)).toBe(0);
  expect(existsSync(join(dir, "docs/features/list.md"))).toBe(false);
  expect(run(["next"], dir)).toBe(0);
  const task = currentTask(dir)!;
  expect(task).toMatchObject({ tier: "trivial", playbook: "feature", feature: "list", spec: "docs/features/list.md", accept: ["GET /reports returns JSON"] });
  expect(readFileSync(join(dir, "docs/features/list.md"), "utf8")).toContain("status: building");
  expect(readRoadmap(dir)!.items.find((i) => i.slug === "list")?.status).toBe("doing");
  // One task at a time.
  expect(run(["next"], dir)).toBe(1);
  // An edited spec's criteria are the contract.
  expect(specAccept(dir, "docs/features/list.md")).toEqual(["GET /reports returns JSON"]);
});

test("a Verified task end marks the roadmap item done and the spec shipped", async () => {
  const { run } = await import("../src/main");
  const dir = tmp();
  write(dir, "workflow.toml", '[verify.trivial]\nrun = []\n');
  write(dir, "docs/plans/roadmap.md", ROADMAP);
  approveRoadmap(dir, OWNER);
  expect(run(["next"], dir)).toBe(0);
  expect(run(["task", "record", "accept:1", "pass", "--note", "curl showed JSON"], dir)).toBe(0);
  expect(run(["task", "end"], dir)).toBe(0);
  expect(readRoadmap(dir)!.items.find((i) => i.slug === "list")?.status).toBe("done");
  expect(readFileSync(join(dir, "docs/features/list.md"), "utf8")).toContain("status: shipped");
  expect(nextItem(readRoadmap(dir)!.items)?.slug).toBe("csv");
});

test("saw next --ticket needs no roadmap", async () => {
  const { run } = await import("../src/main");
  const dir = tmp();
  write(dir, "workflow.toml", "");
  expect(run(["next", "--ticket", "ENG-42", "--title", "Dark mode", "--accept", "the toggle persists"], dir)).toBe(0);
  expect(currentTask(dir)).toMatchObject({ feature: "dark-mode", tier: "standard", accept: ["the toggle persists"] });
  expect(readFileSync(join(dir, "docs/features/dark-mode.md"), "utf8")).toContain('source: "ENG-42"');
});

test("saw start on a new folder inits, writes the roadmap skeleton and opens the foundation task", async () => {
  const { run } = await import("../src/main");
  const dir = tmp();
  expect(run(["start"], dir)).toBe(0);
  expect(existsSync(join(dir, "workflow.toml"))).toBe(true);
  expect(readRoadmap(dir)!.items).toEqual([]);
  expect(currentTask(dir)).toMatchObject({ tier: "complex", playbook: "foundation" });
  expect(currentTask(dir)!.accept).toHaveLength(3);
});

// WP12.5: the default (automation = auto) already turns the vault off through its preset;
// the built-in values stay v1's so automation = assisted keeps them.
test("WP12.5: the lifecycle pieces are on by default, the org off", () => {
  const f = DEFAULTS.features as Table;
  expect(f.docs_step).toBe(true);
  expect(DEFAULTS.automation).toBe("auto");
  expect((DEFAULTS.org as Table).enabled).toBe(false);
  expect((DEFAULTS.tdd as Table).mode).toBe("soft");
});

// Code-review fixes.
test("setItemStatus moves only the exact slug, never a commented example", () => {
  const dir = tmp();
  write(dir, "docs/plans/roadmap.md", "<!--\n- [todo] list: example\n-->\n- [todo] list-v2: second\n- [todo] list: first\n");
  expect(setItemStatus(dir, "list", "doing")).toBe(true);
  expect(readFileSync(join(dir, "docs/plans/roadmap.md"), "utf8")).toBe("<!--\n- [todo] list: example\n-->\n- [todo] list-v2: second\n- [doing] list: first\n");
});

test("risk flags don't raise the tier on payload, file permissions or a database mention", () => {
  expect(specTier("trivial", ["export the request payload as JSON"], "JSON export")).toBe("trivial");
  expect(specTier("standard", ["keeps file permissions"], "Copy files")).toBe("standard");
  expect(specTier("standard", ["reads the database"], "Report")).toBe("standard");
  expect(specTier("standard", ["add a schema migration"], "Tags")).toBe("critical");
});

test("a ticket can't take over another feature's spec", () => {
  const dir = tmp();
  writeSpec(dir, { slug: "list", title: "List", source: "roadmap:list", tier: "standard", accept: ["x"], date: "2026-11-30" });
  expect(() => writeSpec(dir, { slug: "list", title: "List", source: "ENG-77", tier: "standard", accept: [], date: "2026-11-30" })).toThrow(/roadmap:list/);
  expect(writeSpec(dir, { slug: "list", title: "List", source: "roadmap:list", tier: "standard", accept: [], date: "2026-11-30" }).created).toBe(false);
});

test("package.json keywords and peers aren't dependencies; Playwright alone records its source", () => {
  const dir = tmp();
  write(dir, "package.json", JSON.stringify({ keywords: ["react", "express"], peerDependencies: { react: "19" }, devDependencies: { "@playwright/test": "1" } }));
  const { facts, from } = detectStack(dir);
  expect(facts.framework).toBeUndefined();
  expect(facts.test).toBe("playwright");
  expect(from.test).toBe("package.json");
});

test("a Verified end writes the roadmap and spec before recording the verified tree", () => {
  const main = readFileSync(join(import.meta.dir, "..", "src", "main.ts"), "utf8");
  expect(main.indexOf('setSpecStatus(cwd, open.spec, "shipped")')).toBeLessThan(main.indexOf("recordVerifiedTree(cwd);", main.indexOf('setSpecStatus(cwd, open.spec, "shipped")') - 2000));
});

test("saw next refuses while a feature task is open in a worktree", async () => {
  const { run } = await import("../src/main");
  const dir = tmp();
  const wt = tmp();
  write(dir, "workflow.toml", "");
  write(dir, "docs/plans/roadmap.md", ROADMAP);
  approveRoadmap(dir, OWNER);
  write(wt, ".saw/task.json", JSON.stringify({ tier: "critical", playbook: "feature", feature: "list" }));
  write(dir, ".saw/worktree.json", JSON.stringify({ path: wt, name: "feat/list" }));
  expect(run(["next"], dir)).toBe(1);
  expect(currentTask(dir)).toBeUndefined();
});
