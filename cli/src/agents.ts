// Model routing for plugin agents: models live in agent frontmatter.
// Each agent declares its `role:`; sync rewrites its `model:` line from [models].

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Table } from "./defaults";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

interface PhaseEntry { model?: unknown; effort?: unknown }

// [models.phases.<phase>] and [models.phases.<phase>.<tier>]: the tier entry
// wins, then the phase entry, then models.roles.<phase>.
export function phaseSetting(config: Table, role: string, tier?: string): { model: string; effort?: string } {
  const models = (config.models ?? {}) as Record<string, unknown> & { mode?: string; roles?: Record<string, string>; phases?: Record<string, PhaseEntry & Record<string, PhaseEntry>> };
  const phase = models.phases?.[role];
  const byTier = tier && phase && typeof phase[tier] === "object" ? phase[tier] : undefined;
  const pick = (k: keyof PhaseEntry): string | undefined => {
    const v = byTier?.[k] ?? phase?.[k];
    return typeof v === "string" && v ? v : undefined;
  };
  const e = pick("effort");
  const effort = e && EFFORTS.includes(e) ? e : undefined;
  if (models.mode === "single") return { model: "inherit", effort };
  const roles = (models.roles ?? {}) as Record<string, unknown>;
  const paired = tier ? pairEntry(roles[PAIRS[role] ?? ""], tier) : undefined;
  const plain = typeof roles[role] === "string" ? (roles[role] as string) : undefined;
  const alias = pick("model") ?? paired ?? plain ?? "mid";
  return { model: aliasModel(models, alias), effort };
}

// A role maps to cheap | mid | strong, or straight to a model name.
const aliasModel = (models: Record<string, unknown>, alias: string): string => (typeof models[alias] === "string" ? (models[alias] as string) : alias);

// D28 pairing tables: models.roles.implementer|reviewer.<tier> cover these roles.
const PAIRS: Record<string, string> = { implement: "implementer", review: "reviewer", security_review: "reviewer" };
function pairEntry(table: unknown, tier: string): string | undefined {
  // models.roles.reviewer = "opus" applies to every tier.
  if (typeof table === "string") return table || undefined;
  const v = typeof table === "object" && table ? (table as Record<string, unknown>)[tier] : undefined;
  return typeof v === "string" && v ? v : undefined;
}

// The reviewer model for a tier, and the second-opinion model when one is set.
export function reviewerModels(config: Table, tier: string): { reviewer: string; second_opinion?: string } {
  const models = (config.models ?? {}) as Record<string, unknown> & { roles?: Record<string, unknown> };
  const second = pairEntry(models.roles?.second_opinion, tier);
  return { reviewer: modelFor(config, "review", tier), second_opinion: second && models.mode !== "single" ? aliasModel(models, second) : undefined };
}

export function modelFor(config: Table, role: string, tier?: string): string {
  return phaseSetting(config, role, tier).model;
}

export interface SyncedAgent {
  name: string;
  model: string;
  effort?: string;
  // Why the agent file was left alone, e.g. a config model that isn't a plain name.
  skipped?: string;
  changed: boolean;
}

// Main session: plan on opus with implement on sonnet is Claude Code's
// "opusplan" alias, the one pairing a setting can force. Effort comes from the
// plan phase. Only the model and effortLevel keys are set; others are kept.
export function sessionSettings(config: Table, tier?: string): Record<string, string> {
  const plan = phaseSetting(config, "plan", tier);
  const impl = phaseSetting(config, "implement", tier);
  const out: Record<string, string> = {};
  if (/opus/i.test(plan.model) && /sonnet/i.test(impl.model)) out.model = "opusplan";
  if (plan.effort) out.effortLevel = plan.effort;
  return out;
}

export function syncSession(cwd: string, config: Table, dryRun = false): { path: string; set: Record<string, string>; changed: boolean } {
  const path = join(cwd, ".claude", "settings.local.json");
  const set = sessionSettings(config);
  let current: Record<string, unknown> = {};
  let raw: string | undefined;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // Missing: start from an empty object.
  }
  if (raw !== undefined) {
    // Never overwrite a file we can't parse: it would drop the user's settings.
    try {
      current = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error(`${path} is not valid JSON; fix it before saw sync --session`);
    }
  }
  const changed = Object.entries(set).some(([k, v]) => current[k] !== v);
  if (changed && !dryRun) {
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    writeFileSync(path, JSON.stringify({ ...current, ...set }, null, 2) + "\n");
  }
  return { path, set, changed };
}

// The plugin dir SessionStart may sync: --plugin-dir when given, else the installed
// plugin, but never a git checkout of it (its tracked agent files would change).
export function agentsSyncDir(pluginDirArg: string | undefined, pluginRoot: string): string | undefined {
  return pluginDirArg ?? (existsSync(join(pluginRoot, ".git")) ? undefined : pluginRoot);
}

export function syncAgents(pluginDir: string, config: Table, dryRun = false): SyncedAgent[] {
  const dir = join(pluginDir, "agents");
  const out: SyncedAgent[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const path = join(dir, file);
    const text = readFileSync(path, "utf8");
    const role = /^role:[ \t]*(\S+)/m.exec(text)?.[1];
    if (!role) continue;
    const { model, effort } = phaseSetting(config, role);
    // Config is untrusted (a cloned repo's workflow.toml): only a plain model name may
    // reach the frontmatter, never a newline that would add keys such as tools:.
    if (!/^[A-Za-z0-9._[\]-]+$/.test(model)) {
      out.push({ name: file.replace(/\.md$/, ""), model: JSON.stringify(model), changed: false, skipped: "not a plain model name" });
      continue;
    }
    // [^\r\n] keeps a CRLF line ending intact on Windows checkouts.
    let next = text.replace(/^model:[^\r\n]*/m, `model: ${model}`);
    if (!effort) next = next.replace(/^effort:[^\r\n]*\r?\n/m, "");
    else if (/^effort:/m.test(next)) next = next.replace(/^effort:[^\r\n]*/m, `effort: ${effort}`);
    else next = next.replace(/^(model:[^\r\n]*)(\r?\n)/m, `$1$2effort: ${effort}$2`);
    // review.max_turns rewrites an existing maxTurns: line, and only with a whole number,
    // so config can't add frontmatter keys.
    const turns = Number(((config.review ?? {}) as { max_turns?: unknown }).max_turns ?? 0);
    if (Number.isInteger(turns) && turns > 0 && turns <= 500) next = next.replace(/^maxTurns:[^\r\n]*/m, `maxTurns: ${turns}`);
    const changed = next !== text;
    if (changed && !dryRun) writeFileSync(path, next);
    out.push({ name: file.replace(/\.md$/, ""), model, effort, changed });
  }
  return out;
}
