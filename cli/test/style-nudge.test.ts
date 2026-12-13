// Owner addition to stage 1: the style check never blocks or shows the user anything;
// an overrun becomes one line of context on the next turn.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planMigration } from "../src/migrate";
import { styleCheck, styleNudge } from "../src/style";

const config = (mode = "soft") => ({ features: { style_hook: true }, style: { tone: "normal", max_words: 10, mode } });
const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

test("an over-cap reply: no block, no systemMessage, exactly one next-turn line, then cleared", () => {
  for (const mode of ["soft", "hard"]) {
    const dir = mkdtempSync(join(tmpdir(), "saw-style-"));
    expect(styleCheck(dir, config(mode), { last_assistant_message: words(25) })).toBeUndefined();
    const out = styleNudge(dir, config(mode)) as { systemMessage?: string; hookSpecificOutput: { additionalContext: string } };
    expect(out.systemMessage).toBeUndefined();
    expect(out.hookSpecificOutput.additionalContext).toContain("last reply ran 25/10 words");
    expect(out.hookSpecificOutput.additionalContext.match(/last reply ran/g)).toHaveLength(1);
    expect(existsSync(join(dir, ".saw", "style-overrun.json"))).toBe(false);
    const next = styleNudge(dir, config(mode)) as { hookSpecificOutput: { additionalContext: string } } | undefined;
    expect(next?.hookSpecificOutput.additionalContext ?? "").not.toContain("last reply ran");
  }
});

test("under the cap nothing is recorded; soft adds nothing, hard restates the cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-style-"));
  expect(styleCheck(dir, config(), { last_assistant_message: words(5) })).toBeUndefined();
  expect(existsSync(join(dir, ".saw", "style-overrun.json"))).toBe(false);
  expect(styleNudge(dir, config())).toBeUndefined();
  expect(JSON.stringify(styleNudge(dir, config("hard")))).toContain("≤10 words");
});

test("style.mode = off records nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-style-"));
  expect(styleCheck(dir, config("off"), { last_assistant_message: words(25) })).toBeUndefined();
  expect(existsSync(join(dir, ".saw", "style-overrun.json"))).toBe(false);
  expect(styleNudge(dir, config("off"))).toBeUndefined();
});

test("saw migrate rewrites style.mode hard to soft and says so", () => {
  const m = planMigration({ "style.mode": "hard" });
  expect(m.set).toContainEqual(["style.mode", "soft"]);
  expect(m.notes?.join(" ")).toContain("never blocks");
  expect(planMigration({ "style.mode": "off" }).set).toEqual([]);
});
