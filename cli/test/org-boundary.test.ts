// ADR 0005: saw core is the single-agent lifecycle; the org is an opt-in module in
// packages/org. Core must never import it (it only runs it as a process when org.enabled
// is on), and the org's source may import core only through cli/src/core-api.ts.

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { resolve } from "../src/config";
import { CORE_API_VERSION } from "../src/core-api";
import { guardHook } from "../src/guard";
import { run } from "../src/main";
import { identity, isOrgCommand, stricterLevel } from "../src/org-gate";

const ROOT = join(import.meta.dir, "..", "..");
const CORE = join(ROOT, "cli", "src");
const ORG = join(ROOT, "packages", "org");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|js|mjs|cjs)$/.test(name) ? [path] : [];
  });
}

// Every module specifier: static and type imports, re-exports, import() and require().
function specifiers(text: string): string[] {
  const out: string[] = [];
  for (const re of [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']/g, /\brequire\s*\(\s*["']([^"']+)["']/g]) {
    for (const m of text.matchAll(re)) out.push(m[1]!);
  }
  return out;
}

const resolved = (file: string, spec: string) => (spec.startsWith(".") ? resolvePath(dirname(file), spec) : spec);

test("the import scanner sees every import form (so the checks below can fail)", () => {
  const text = `import a from "./x";\nimport type { B } from "../y";\nexport { c } from "./z";\nimport "./side";\nconst d = await import("./dyn");\nconst e = require("./req");\n`;
  expect(specifiers(text).sort()).toEqual(["../y", "./dyn", "./req", "./side", "./x", "./z"]);
});

test("saw core never imports packages/org", () => {
  const bad: string[] = [];
  for (const file of files(CORE)) {
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const target = resolved(file, spec);
      if (target.startsWith(ORG) || /packages[\\/]org/.test(spec) || spec.startsWith("@sams-agentic-workflow/org")) bad.push(`${relative(ROOT, file)} -> ${spec}`);
    }
  }
  expect(bad).toEqual([]);
});

test("the org's source reaches core only through cli/src/core-api.ts", () => {
  const api = join(CORE, "core-api");
  const bad: string[] = [];
  for (const file of files(join(ORG, "src"))) {
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const target = resolved(file, spec);
      if (target.startsWith(ROOT) && !target.startsWith(ORG) && target !== api && target !== `${api}.ts`) bad.push(`${relative(ROOT, file)} -> ${spec}`);
    }
  }
  expect(bad).toEqual([]);
  expect(CORE_API_VERSION).toBe(1);
});

test("org-gate.ts imports nothing from core (config.ts takes ID from it; a cycle would break at load)", () => {
  const specs = specifiers(readFileSync(join(CORE, "org-gate.ts"), "utf8"));
  expect(specs.filter((s) => s.startsWith("."))).toEqual([]);
});

// ---- the seam's behaviour ------------------------------------------------------

function project(workflow: string) {
  const home = mkdtempSync(join(tmpdir(), "saw-seam-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "saw-seam-proj-"));
  writeFileSync(join(home, "config.toml"), "");
  writeFileSync(join(cwd, "workflow.toml"), workflow);
  return { home, cwd };
}

function quiet<T>(fn: () => T): { value: T; out: string } {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (s: string) => lines.push(String(s));
  console.error = (s: string) => lines.push(String(s));
  try {
    return { value: fn(), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
  }
}

function withHome<T>(home: string, fn: () => T): T {
  const saved = process.env.SAW_HOME;
  process.env.SAW_HOME = home;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.SAW_HOME;
    else process.env.SAW_HOME = saved;
  }
}

test("stricterLevel only ever tightens; anything it can't read becomes never", () => {
  expect(stricterLevel("allow", "ask")).toBe("ask");
  expect(stricterLevel("ask", "allow")).toBe("ask");
  expect(stricterLevel("ask", "auto")).toBe("ask");
  expect(stricterLevel("allow", "propose")).toBe("propose");
  expect(stricterLevel("allow", "yolo")).toBe("never");
  expect(stricterLevel("allow", undefined)).toBe("allow");
});

test("isOrgCommand names the commands core forwards", () => {
  for (const [c, s] of [["role", "list"], ["team", "show"], ["process", "show"], ["org", "lint"]] as const) expect(isOrgCommand(c, s)).toBe(true);
  for (const [c, s] of [["org", "enable"], ["org", "disable"], ["task", "start"], [undefined, undefined]] as const) expect(isOrgCommand(c, s)).toBe(false);
});

test("org off: no spawn, and a set SAW_ROLE fails closed for changes but not reads", () => {
  const config = { org: { enabled: false }, autonomy: { actions: { push: "allow" } } };
  expect(identity(config, { tool_name: "Edit" }, "/tmp", {})).toEqual({ config });
  expect(identity(config, { tool_name: "Read" }, "/tmp", { SAW_ROLE: "qa" })).toEqual({ config, role: "qa" });
  const denied = identity(config, { tool_name: "Edit" }, "/tmp", { SAW_ROLE: "qa" });
  expect(denied.verdict?.decision).toBe("deny");
  expect(denied.verdict?.reason).toMatch(/org module.*off.*saw org enable/);
});

test("org off: saw role|team|process|org lint say so and exit 1", () => {
  const p = project("");
  for (const argv of [["role", "list"], ["team", "list"], ["process", "show", "sdlc-v1"], ["org", "lint"]]) {
    const r = withHome(p.home, () => quiet(() => run(argv, p.cwd)));
    expect(r.value).toBe(1);
    expect(r.out).toMatch(/org module, which is off; run saw org enable/);
  }
});

test("org on: saw org lint runs in the org's own process and its exit code comes back", () => {
  const p = project(`[org]\nenabled = true\n`);
  expect(withHome(p.home, () => run(["org", "lint"], p.cwd))).toBe(0);
  mkdirSync(join(p.cwd, "processes"), { recursive: true });
  writeFileSync(join(p.cwd, "processes", "bad.toml"), `id = "bad"\n[stages.a]\nowner = "ghost"\nnext = []\n`);
  expect(withHome(p.home, () => run(["org", "lint"], p.cwd))).toBe(1);
});

test("saw org enable|disable write org.enabled in the chosen layer", () => {
  const p = project("");
  expect(withHome(p.home, () => quiet(() => run(["org", "enable"], p.cwd))).value).toBe(0);
  expect(readFileSync(join(p.cwd, "workflow.toml"), "utf8")).toMatch(/\[org\][^[]*enabled = true/);
  expect(withHome(p.home, () => quiet(() => run(["org", "disable", "--scope", "local"], p.cwd))).value).toBe(0);
  expect(readFileSync(join(p.cwd, "workflow.local.toml"), "utf8")).toMatch(/\[org\][^[]*enabled = false/);
});

test("org on: a role answered by the org process tightens the guard", () => {
  const p = project(`[org]\nenabled = true\n`);
  writeFileSync(join(p.cwd, "workflow.local.toml"), `[autonomy.actions]\npush = "allow"\n[safety]\npush = "allow"\n`);
  mkdirSync(join(p.cwd, "roles"), { recursive: true });
  writeFileSync(join(p.cwd, "roles", "shipper.md"), `---\nid: shipper\ntitle: shipper\nautonomy: { push: ask }\n---\nShips.\n`);
  const config = withHome(p.home, () => resolve(p.cwd).config);
  const input = { tool_name: "Bash", tool_input: { command: "git push origin feat/x" } };
  const out = guardHook(config, input, p.cwd, { SAW_ROLE: "shipper" }, p.home) as { hookSpecificOutput?: { permissionDecision?: string } } | undefined;
  expect(out?.hookSpecificOutput?.permissionDecision).toBe("ask");
});

test("saw api task|checks|review|handoff --json answer with the API version", () => {
  const p = project("[features]\nbranch_guard = false\n");
  for (const sub of ["task", "checks", "review", "handoff"]) {
    const r = withHome(p.home, () => quiet(() => run(["api", sub, "--json"], p.cwd)));
    expect(r.value).toBe(0);
    expect(JSON.parse(r.out).api).toBe(CORE_API_VERSION);
  }
  expect(withHome(p.home, () => quiet(() => run(["api", "task"], p.cwd))).value).toBe(1);
  expect(withHome(p.home, () => quiet(() => run(["api", "nope", "--json"], p.cwd))).value).toBe(1);
});
