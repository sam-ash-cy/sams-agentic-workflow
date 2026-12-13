import { expect, test } from "bun:test";
import { bumpProblems, isCode } from "../src/version-bump";

const versions = (base: Record<string, string>, head: Record<string, string>) => (path: string, side: "base" | "head"): string | undefined => (side === "base" ? base : head)[path];
const ROOT = ".claude-plugin/plugin.json";
const BAND = "mods/prompt-band/.claude-plugin/plugin.json";

test("shipped code with the same root version fails; a bump passes", () => {
  expect(bumpProblems(["cli/src/branch.ts"], versions({ [ROOT]: "1.0.0" }, { [ROOT]: "1.0.0" }))[0]).toContain("still 1.0.0");
  expect(bumpProblems(["cli/src/branch.ts"], versions({ [ROOT]: "1.0.0" }, { [ROOT]: "1.0.1" }))).toEqual([]);
  for (const p of ["hooks/hooks.json", "skills/router/SKILL.md", "agents/code-reviewer.md", "packages/org/src/a.ts"]) {
    expect(bumpProblems([p], versions({ [ROOT]: "1" }, { [ROOT]: "1" }))).toHaveLength(1);
  }
});

test("docs-only changes are exempt", () => {
  expect(bumpProblems(["docs/CONFIG.md", "README.md", "CHANGELOG.md", "cli/README.md"], versions({ [ROOT]: "1" }, { [ROOT]: "1" }))).toEqual([]);
  expect(isCode("cli/README.md")).toBe(false);
  expect(isCode("skills/router/SKILL.md")).toBe(true);
});

test("each changed mod needs its own bump; a removed mod needs none", () => {
  const base = { [ROOT]: "1", [BAND]: "1" };
  expect(bumpProblems(["mods/prompt-band/hooks/a.ts"], versions(base, { [ROOT]: "2", [BAND]: "1" }))[0]).toContain("prompt-band mod changed");
  expect(bumpProblems(["mods/prompt-band/hooks/a.ts"], versions(base, { [ROOT]: "2", [BAND]: "2" }))).toEqual([]);
  expect(bumpProblems(["mods/render/hooks/a.ts"], versions(base, { [ROOT]: "2" }))).toEqual([]);
});
