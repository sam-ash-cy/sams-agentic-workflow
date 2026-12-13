// Plan 00 step 10: the audit's Bloat decisions. Merged feature groups (insights,
// context, recommend), pipeline stages in place of three toggles, the mod features
// opt-in under auto, deprecations, and `saw migrate` to rewrite the old keys.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flatten, resolve } from "../src/config";
import { DEFAULTS, DESCRIPTIONS } from "../src/defaults";
import { run } from "../src/main";
import { migrate, migrateLayers, migrationHint, planMigration } from "../src/migrate";

// `saw migrate --global` rewrites only ~/.saw/config.toml (and Claude Code's plugin
// settings); the project's tracked workflow.toml stays as it is.
test("--global migrates only the global layer", () => {
  expect(migrateLayers(true)).toEqual(["global"]);
  expect(migrateLayers(false)).toEqual(["project", "local"]);
  const toml = "[review_session]\nenabled = true\n";
  const { cwd, paths } = project(toml);
  writeFileSync(join(cwd, "global.toml"), toml);
  const ms = migrate({ ...paths, global: join(cwd, "global.toml") }, false, migrateLayers(true));
  expect(ms.map((m) => m.file)).toEqual([join(cwd, "global.toml")]);
  expect(readFileSync(paths.project, "utf8")).toBe(toml);
});

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.SAW_AUTOMATION;
  delete process.env.SAW_AUTOMATION;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SAW_AUTOMATION;
  else process.env.SAW_AUTOMATION = saved;
});

function project(toml: string): { cwd: string; paths: { global: string; project: string; local: string } } {
  const cwd = mkdtempSync(join(tmpdir(), "saw-migrate-"));
  writeFileSync(join(cwd, "workflow.toml"), toml);
  const none = join(cwd, "none.toml");
  return { cwd, paths: { global: none, project: join(cwd, "workflow.toml"), local: join(cwd, "workflow.local.toml") } };
}
const flat = (toml: string): Record<string, unknown> => {
  const { cwd, paths } = project(toml);
  return flatten(resolve(cwd, {}, paths).config);
};

test("the merged groups have defaults and descriptions", () => {
  const f = DEFAULTS.features as Record<string, boolean>;
  expect([f.insights, f.context]).toEqual([true, true]);
  expect((DEFAULTS.pipeline as { stages: string[] }).stages).toEqual(["grill", "skills", "docs"]);
  for (const k of ["features.insights", "features.context", "pipeline.stages"]) expect(DESCRIPTIONS[k]).toBeTruthy();
});

test("a group key sets its members; a member set in the same layer wins", () => {
  const f = flat("[features]\ninsights = false\ncontext = false\nrecommend = false\nmetrics = true\n");
  expect([f["features.retro"], f["features.audit"], f["features.metrics"]]).toEqual([false, false, true]);
  expect([f["features.style_hook"], f["features.compact_nudge"], f["features.budgets"]]).toEqual([false, false, false]);
  expect(f["features.skill_finder"]).toBe(false);
});

test("pipeline.stages turns the stage toggles on and off", () => {
  const f = flat('[pipeline]\nstages = ["docs"]\n');
  expect([f["features.grilling"], f["features.task_skills"], f["features.docs_step"]]).toEqual([false, false, true]);
  const { cwd, paths } = project('[pipeline]\nstages = ["nope"]\n');
  expect(resolve(cwd, {}, paths).warnings.join("\n")).toContain("pipeline.stages");
});

test("under auto the mod features are opt-in; assisted keeps v1's defaults, advisor off everywhere", () => {
  const auto = flat("");
  for (const k of ["obsidian", "brag", "unslop", "about_me", "advisor"]) expect(auto[`features.${k}`]).toBe(false);
  const assisted = flat('automation = "assisted"\n');
  expect([assisted["features.obsidian"], assisted["features.about_me"], assisted["features.advisor"]]).toEqual([true, true, false]);
});

test("planMigration folds agreeing members into the group and keeps a split group", () => {
  const p = planMigration({
    "features.retro": false, "features.metrics": false, "features.audit": false,
    "features.style_hook": false, "features.budgets": true,
    "features.grilling": false,
    "features.implementer": true,
  });
  expect(p.set).toContainEqual(["features.insights", false]);
  expect(p.unset).toEqual(expect.arrayContaining(["features.retro", "features.metrics", "features.audit", "features.grilling"]));
  expect(p.set).toContainEqual(["pipeline.stages", ["skills", "docs"]]);
  expect(p.kept.join(" ")).toContain("features.style_hook");
  expect(p.deprecated.join(" ")).toContain("features.implementer");
});

test("saw migrate rewrites the project file, --dry-run doesn't, and a second run has nothing to do", () => {
  const toml = "# mine\n[features]\nretro = false\nmetrics = false\naudit = false\nskill_finder = false\nrecommend = false\n";
  const { cwd, paths } = project(toml);
  expect(migrationHint(paths)).toContain("saw migrate");
  expect(run(["migrate", "--dry-run"], cwd)).toBe(0);
  expect(readFileSync(paths.project, "utf8")).toBe(toml);
  const done = migrate(paths, false);
  expect(done.some((p) => p.set.length > 0)).toBe(true);
  const text = readFileSync(paths.project, "utf8");
  expect(text).toContain("# mine");
  expect(text).toContain("insights = false");
  expect(text).not.toContain("retro");
  expect(text).not.toContain("skill_finder");
  // Same effective config after the rewrite.
  expect(flatten(resolve(cwd, {}, paths).config)["features.metrics"]).toBe(false);
  expect(migrationHint(paths)).toBeUndefined();
  expect(migrate(paths, false).every((p) => p.set.length === 0 && p.unset.length === 0)).toBe(true);
});

// Plan 15 stage 1: review_session is removed, so migrate rewrites it (evidence to signed).
test("removed settings are rewritten: review_session evidence becomes signed", () => {
  const { paths } = project('[verify]\nrequire_review_evidence = "review_session"\n[review_session]\nenabled = true\n');
  expect(migrationHint(paths)!).toContain("review_session");
  migrate(paths, false);
  const text = readFileSync(paths.project, "utf8");
  expect(text).toContain('require_review_evidence = "signed"');
  expect(text).not.toContain("review_session");
  expect(migrationHint(paths)).toBeUndefined();
});
