// saw migrate (plan 00, feature cleanup): rewrite the settings the audit's Bloat section
// merged, and name the deprecated ones. Merged members whose values agree fold into
// their group; a split group is kept as it is (the members still work). Stage
// toggles become pipeline.stages. Deprecated settings are reported, never rewritten:
// they go in plan 03 with the code behind them.
// Plan 15 stage 1: the removed settings ([review_session], [sessions], [autopilot]) are
// rewritten, a backup of each file is kept first, and --global also turns off the mods
// folded into the core (their settings carried to the core keys) in ~/.claude/settings.json.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FEATURE_GROUPS, flatten, STAGE_FEATURES, writeSetting, type LayerPaths } from "./config";
import type { Value } from "./defaults";
import { readToml } from "./toml";

interface Deprecation {
  setting: string;
  // The deprecated value.
  value: Value;
  why: string;
}
// Deprecated settings and what replaces them (removed in plan 03).
export const DEPRECATED: Deprecation[] = [
  { setting: "features.implementer", value: true, why: "the implementer agent gives way to implementer sessions (saw org run, plan 03)" },
];
// Tables removed in plan 15 stage 1: every key in them is unset.
const REMOVED_TABLES = ["review_session", "sessions", "autopilot"];
// Commands on their way out, for their own output.
export const DEPRECATED_COMMANDS: Record<string, string> = {
  next: "the /planner-and-orchestrator skill replaces it (plan 15)",
  plan: "the /planner-and-orchestrator skill replaces it (plan 15)",
  start: "/setup-project and /register-task replace it (plan 15)",
  roadmap: "the /planner-and-orchestrator skill replaces it (plan 15)",
};

export interface Migration {
  file?: string;
  set: [string, Value][];
  unset: string[];
  // Old settings left in place, and why.
  kept: string[];
  deprecated: string[];
  // Why a value was rewritten, for the output.
  notes?: string[];
}

export function planMigration(values: Record<string, Value>): Migration {
  const m: Migration = { set: [], unset: [], kept: [], deprecated: [] };
  for (const [group, members] of Object.entries(FEATURE_GROUPS)) {
    const present = members.filter((name) => name in values);
    if (!present.length) continue;
    // recommend is both the group and a live setting: only skill_finder is old there.
    const live = group === "features.recommend";
    const all = live ? [group, ...members] : members;
    const vals = new Set(all.filter((name) => name in values).map((name) => values[name]));
    if (vals.size === 1 && (live || present.length === members.length)) {
      const v = [...vals][0]!;
      if (values[group] !== v) m.set.push([group, v]);
      m.unset.push(...present);
    } else {
      m.kept.push(`${present.join(", ")} (kept: they don't agree, or only some are set; ${group} would set them all)`);
    }
  }
  const toggles = Object.values(STAGE_FEATURES).filter((name) => name in values);
  if (toggles.length && !("pipeline.stages" in values)) {
    const stages = Object.entries(STAGE_FEATURES).filter(([, name]) => values[name] !== false).map(([s]) => s);
    m.set.push(["pipeline.stages", stages]);
    m.unset.push(...toggles);
  }
  // Plan 15: review_session evidence becomes signed; the removed tables go.
  if (values["verify.require_review_evidence"] === "review_session") m.set.push(["verify.require_review_evidence", "signed"]);
  // The style check no longer blocks a reply: hard only restates the cap every turn.
  if (values["style.mode"] === "hard") {
    m.set.push(["style.mode", "soft"]);
    m.notes = [...(m.notes ?? []), "style.mode hard -> soft: the style check never blocks a reply now; an overrun gets one line on the next turn (style.mode = hard still restates the cap every turn, if you set it again)"];
  }
  const queue = values["autopilot.queue"];
  if (typeof queue === "string" && !("plan.queue" in values)) m.set.push(["plan.queue", queue]);
  for (const name of Object.keys(values)) if (REMOVED_TABLES.some((t) => name.startsWith(`${t}.`))) m.unset.push(name);
  for (const d of DEPRECATED) {
    if (values[d.setting] === d.value) m.deprecated.push(`${d.setting} = ${JSON.stringify(d.value)}: ${d.why}`);
  }
  return m;
}

const LAYERS = ["project", "local", "global"] as const;

const stamp = (): string => new Date().toISOString().replace(/[:.]/g, "-");
// A copy of the file as it was, next to it, before saw migrate changes it.
function backup(file: string): string {
  const to = `${file}.bak-${stamp()}`;
  copyFileSync(file, to);
  return to;
}

// A removed table's header (and its comments) once none of its keys are left.
function dropEmptyTables(file: string): void {
  const lines = readFileSync(file, "utf8").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = /^\s*\[([\w.]+)\]\s*$/.exec(lines[i]!);
    if (header && REMOVED_TABLES.includes(header[1]!.split(".")[0]!)) {
      let j = i + 1;
      while (j < lines.length && !/^\s*\[/.test(lines[j]!)) j++;
      if (lines.slice(i + 1, j).every((l) => !l.trim() || l.trim().startsWith("#"))) {
        i = j - 1;
        continue;
      }
    }
    out.push(lines[i]!);
  }
  writeFileSync(file, out.join("\n").replace(/\n{3,}/g, "\n\n"));
}

export const claudeSettingsPath = (): string => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json");
const MARKET = "@sams-agentic-workflow";
// Mods folded into the core, or dropped, and the engineering plugin (plan 15 A.5, Part I).
export const RETIRED_PLUGINS = ["guardrail-hook", "pre-pr-gate", "context-guard", "secrets-redactor", "trail-nudge", "context-saver", "render", "engineering"];

// The folded mods' options, as core settings (only those the global layer doesn't set).
function carriedSettings(configs: Record<string, { options?: Record<string, unknown> }>, enabled: Record<string, unknown>): [string, Value][] {
  const out: [string, Value][] = [];
  const opts = (m: string): Record<string, unknown> => configs[`${m}${MARKET}`]?.options ?? {};
  const cg = opts("context-guard");
  if (typeof cg.forcePct === "number") out.push(["context.force_at", cg.forcePct >= 100 ? 0 : cg.forcePct / 100]);
  if (typeof cg.warnPct === "number") out.push(["context.suggest_compact_at", [cg.warnPct / 100]]);
  if (enabled[`guardrail-hook${MARKET}`] === true) out.push(["branch.enforce_names", true]);
  if (opts("secrets-redactor").blockHardcoded === false) out.push(["safety.redact", false]);
  return out;
}

// --global: turn off the retired plugins in ~/.claude/settings.json and carry their
// settings to ~/.saw/config.toml.
function migratePlugins(claude: string, global: string, dryRun: boolean): Migration | undefined {
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(readFileSync(claude, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const enabled = (settings.enabledPlugins ?? {}) as Record<string, unknown>;
  const off = RETIRED_PLUGINS.map((m) => `${m}${MARKET}`).filter((k) => enabled[k] === true);
  const have = flatten(readToml(global) ?? {});
  const carry = carriedSettings((settings.pluginConfigs ?? {}) as Record<string, { options?: Record<string, unknown> }>, enabled).filter(([k]) => !(k in have));
  if (!off.length && !carry.length) return undefined;
  const m: Migration = { file: claude, set: carry, unset: off.map((k) => `enabledPlugins.${k}`), kept: [], deprecated: [] };
  if (dryRun) return m;
  if (off.length) {
    backup(claude);
    writeFileSync(claude, JSON.stringify({ ...settings, enabledPlugins: { ...enabled, ...Object.fromEntries(off.map((k) => [k, false])) } }, null, 2) + "\n");
  }
  if (carry.length && existsSync(global)) backup(global);
  for (const [k, v] of carry) writeSetting(global, "global", k, v);
  return m;
}

// The layers `saw migrate` rewrites: the project's files by default, only the
// global config with --global (it must not touch a tracked workflow.toml).
export function migrateLayers(global: boolean): readonly string[] {
  return global ? ["global"] : ["project", "local"];
}

// Rewrite every layer file that exists (dryRun: plan only), each backed up first.
export function migrate(paths: LayerPaths, dryRun: boolean, layers: readonly string[] = ["project", "local"], claudeSettings?: string): Migration[] {
  const out: Migration[] = [];
  for (const layer of LAYERS) {
    if (!layers.includes(layer)) continue;
    const file = paths[layer];
    if (!existsSync(file)) continue;
    const m = { ...planMigration(flatten(readToml(file) ?? {})), file };
    if (!dryRun && (m.unset.length || m.set.length)) {
      backup(file);
      for (const name of m.unset) writeSetting(file, layer, name, undefined);
      for (const [name, value] of m.set) writeSetting(file, layer, name, value);
      dropEmptyTables(file);
    }
    out.push(m);
  }
  if (layers.includes("global") && claudeSettings) {
    const m = migratePlugins(claudeSettings, paths.global, dryRun);
    if (m) out.push(m);
  }
  return out;
}

// One line for SessionStart when a settings file still uses old settings.
export function migrationHint(paths: LayerPaths): string | undefined {
  const found: string[] = [];
  for (const m of migrate(paths, true, LAYERS)) {
    found.push(...m.unset, ...m.kept.map((k) => k.split(" (")[0]!), ...m.deprecated.map((d) => d.split(" = ")[0]!));
  }
  if (!found.length) return undefined;
  return `saw: old or deprecated settings (${[...new Set(found)].join(", ")}); run \`saw migrate --dry-run\` to see the rewrite, then \`saw migrate\``;
}

export function formatMigration(ms: Migration[], dryRun: boolean): string[] {
  const lines: string[] = [];
  for (const m of ms) {
    if (!m.set.length && !m.unset.length && !m.kept.length && !m.deprecated.length && !m.notes?.length) continue;
    lines.push(`${m.file}:`);
    for (const name of m.unset) lines.push(`  ${dryRun ? "would remove" : "removed"} ${name}`);
    for (const [name, v] of m.set) lines.push(`  ${dryRun ? "would set" : "set"} ${name} = ${JSON.stringify(v)}`);
    for (const k of m.kept) lines.push(`  kept ${k}`);
    for (const d of m.deprecated) lines.push(`  deprecated ${d}`);
    for (const n of m.notes ?? []) lines.push(`  note ${n}`);
  }
  if (!lines.length) lines.push("saw migrate: nothing to migrate");
  return lines;
}
