// saw migrate (plan 00, feature cleanup): rewrite the settings the audit's Bloat section
// merged, and name the deprecated ones. Merged members whose values agree fold into
// their group; a split group is kept as it is (the members still work). Stage
// toggles become pipeline.stages. Deprecated settings are reported, never rewritten:
// they go in plan 03 with the code behind them.
import { existsSync } from "node:fs";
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
  { setting: "review_session.enabled", value: true, why: "review sessions give way to in-session reviewer subagents (signed review evidence)" },
  { setting: "verify.require_review_evidence", value: "review_session", why: "use signed: reviewer subagents sign their verdicts" },
];
// Commands on their way out, for their own output.
export const DEPRECATED_COMMANDS: Record<string, string> = {
  split: "saw split is deprecated and goes in plan 03; saw org run replaces it",
  "review-session": "saw review-session is deprecated and goes in plan 03; reviewer subagents replace it",
};

export interface Migration {
  file?: string;
  set: [string, Value][];
  unset: string[];
  // Old settings left in place, and why.
  kept: string[];
  deprecated: string[];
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
  for (const d of DEPRECATED) {
    if (values[d.setting] === d.value) m.deprecated.push(`${d.setting} = ${JSON.stringify(d.value)}: ${d.why}`);
  }
  return m;
}

const LAYERS = ["project", "local", "global"] as const;

// Rewrite every layer file that exists (dryRun: plan only).
export function migrate(paths: LayerPaths, dryRun: boolean, layers: readonly string[] = ["project", "local"]): Migration[] {
  const out: Migration[] = [];
  for (const layer of LAYERS) {
    if (!layers.includes(layer)) continue;
    const file = paths[layer];
    if (!existsSync(file)) continue;
    const m = { ...planMigration(flatten(readToml(file) ?? {})), file };
    if (!dryRun) {
      for (const name of m.unset) writeSetting(file, layer, name, undefined);
      for (const [name, value] of m.set) writeSetting(file, layer, name, value);
    }
    out.push(m);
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
    if (!m.set.length && !m.unset.length && !m.kept.length && !m.deprecated.length) continue;
    lines.push(`${m.file}:`);
    for (const name of m.unset) lines.push(`  ${dryRun ? "would remove" : "removed"} ${name}`);
    for (const [name, v] of m.set) lines.push(`  ${dryRun ? "would set" : "set"} ${name} = ${JSON.stringify(v)}`);
    for (const k of m.kept) lines.push(`  kept ${k}`);
    for (const d of m.deprecated) lines.push(`  deprecated ${d}`);
  }
  if (!lines.length) lines.push("saw migrate: nothing to migrate");
  return lines;
}
