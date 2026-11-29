// The installed plugin is a snapshot Claude Code never refreshes on its own: saw doctor and
// session start warn when it differs from its marketplace source or from this saw.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginDrift } from "../src/plugin-version";

const ID = ["sams-agentic-workflow", "sams-agentic-workflow"].join("@");

function setup(installed: string | undefined, source: string | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), "saw-cfg-"));
  const src = mkdtempSync(join(tmpdir(), "saw-src-"));
  mkdirSync(join(dir, "plugins"), { recursive: true });
  if (installed) writeFileSync(join(dir, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [ID]: [{ scope: "user", version: installed, installPath: join(dir, "cache"), gitCommitSha: "abc" }] } }));
  if (source) {
    mkdirSync(join(src, ".claude-plugin"), { recursive: true });
    writeFileSync(join(src, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "sams-agentic-workflow", version: source }));
    writeFileSync(join(dir, "plugins", "known_marketplaces.json"), JSON.stringify({ "sams-agentic-workflow": { source: { source: "directory", path: src } } }));
  }
  return dir;
}

test("all three agree: no warning", () => {
  expect(pluginDrift(setup("1.0.4", "1.0.4"), "1.0.4")).toBeUndefined();
});

test("installed snapshot behind its source: warn with the update commands", () => {
  const w = pluginDrift(setup("1.0.0", "1.0.4"), "1.0.4")!;
  expect(w).toContain("1.0.0");
  expect(w).toContain("1.0.4");
  expect(w).toContain("claude plugin marketplace update sams-agentic-workflow");
  expect(w).toContain(`claude plugin update ${ID}`);
  expect(w).toContain("restart");
});

test("this saw differs from the installed plugin: warn", () => {
  expect(pluginDrift(setup("1.0.4", "1.0.4"), "2.0.0-beta.1")).toContain("2.0.0-beta.1");
});

test("not installed or unreadable: silent (doctor reports a missing plugin elsewhere)", () => {
  expect(pluginDrift(setup(undefined, "1.0.4"), "1.0.4")).toBeUndefined();
  expect(pluginDrift(join(tmpdir(), "saw-none-" + Date.now()), "1.0.4")).toBeUndefined();
});
