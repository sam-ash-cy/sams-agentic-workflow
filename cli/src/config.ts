// Layered settings: defaults < global < project < local < per-task override.
// Values are tracked per dotted key so `saw config show --resolved` can say
// which layer each one came from.

import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import { branchSettings } from "./branch";
import { DEFAULTS, ENUMS, type Table, type Value } from "./defaults";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readIfExists } from "./fs";
import { ID } from "./org-gate";
import { patchToml, readToml, stringifyToml } from "./toml";

export type Layer = "default" | "global" | "business" | "project" | "local" | "override" | `enforcement=${string}` | `automation=${string}`;

export interface Resolved {
  config: Table;
  sources: Record<string, Layer>;
  warnings: string[];
  // The business.toml that applied (org.business), if any.
  business?: string;
}

// org.business ids: plain names, never paths (T4 in docs/plans/v2/01-org-kernel.md).
export const BUSINESS_ID = ID;
// Keys of business.toml that describe the business rather than set anything.
const BUSINESS_META = ["id", "title", "projects"];

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => {
    const full = resolvePath(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
};

// The business layer for this project: ~/.saw/businesses/<id>/business.toml, only when
// it lists the project in `projects`, so a cloned repo naming one of your businesses
// can't take its (trusted, possibly looser) settings (T4).
export function businessFor(cwd: string, id: string, home: string): { dir?: string; path?: string; values?: Record<string, Value>; warning?: string } {
  if (!BUSINESS_ID.test(id)) return { warning: `org.business "${id}" must match ${BUSINESS_ID.source} (ignored)` };
  const dir = join(home, "businesses", id);
  const path = join(dir, "business.toml");
  const table = readToml(path);
  if (!table) return { warning: `business "${id}": no ${path} (ignored)` };
  const projects = Array.isArray(table.projects) ? table.projects.filter((p): p is string => typeof p === "string") : [];
  if (!projects.some((p) => samePath(p, cwd))) return { warning: `business "${id}" doesn't list this project in ${path} (projects = [...]); its settings don't apply` };
  const settings: Table = { ...table };
  for (const k of BUSINESS_META) delete settings[k];
  const values = flatten(settings);
  // A business can't name another business: the id comes from your layers only.
  delete values["org.business"];
  return { dir, path, values };
}

export interface LayerPaths {
  global: string;
  project: string;
  local: string;
}

export function layerPaths(cwd: string, home = process.env.SAW_HOME ?? join(homedir(), ".saw")): LayerPaths {
  return {
    global: join(home, "config.toml"),
    project: join(cwd, "workflow.toml"),
    local: join(cwd, "workflow.local.toml"),
  };
}

function isTable(v: Value | undefined): v is Table {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function flatten(table: Table, prefix = ""): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(table)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isTable(v)) Object.assign(out, flatten(v, key));
    else out[key] = v;
  }
  return out;
}

export function setPath(table: Table, key: string, value: Value): void {
  const parts = key.split(".");
  let node = table;
  for (const part of parts.slice(0, -1)) {
    if (!isTable(node[part])) node[part] = {};
    node = node[part] as Table;
  }
  node[parts[parts.length - 1]!] = value;
}

export function unsetPath(table: Table, key: string): boolean {
  const parts = key.split(".");
  let node: Value | undefined = table;
  for (const part of parts.slice(0, -1)) {
    node = isTable(node) ? node[part] : undefined;
  }
  const last = parts[parts.length - 1]!;
  if (!isTable(node) || !(last in node)) return false;
  delete node[last];
  return true;
}

export const DEFAULT_KEYS = flatten(DEFAULTS);

// Names that would walk setPath onto the prototype chain instead of a settings table.
const UNSAFE_SEGMENTS = ["__proto__", "constructor", "prototype"];

export function isKnownKey(key: string): boolean {
  if (key.split(".").some((part) => UNSAFE_SEGMENTS.includes(part))) return false;
  if (key in DEFAULT_KEYS) return true;
  // Tables whose children are open-ended (per-tier check sets, per-role models).
  return /^verify\.[a-z_]+\.(run|extends)$/.test(key) || /^models\.roles\.[a-z_]+$/.test(key) || /^models\.phases\.[a-z_]+\.((trivial|standard|complex|critical)\.)?(model|effort)$/.test(key) || /^checks\.[a-z_]+$/.test(key);
}

export function validate(key: string, value: Value): string | undefined {
  if (!isKnownKey(key)) return `unknown key "${key}"`;
  const allowed = ENUMS[key];
  if (allowed && !allowed.includes(String(value))) return `"${key}" must be one of ${allowed.join(" | ")}`;
  if (key.startsWith("checks.") && typeof value !== "string") return `"${key}" must be a command string`;
  if (key === "org.business" && value !== "" && !BUSINESS_ID.test(String(value))) return `"${key}" must match ${BUSINESS_ID.source}`;
  if ((key === "org.default_team" || key === "org.default_process") && value !== "" && !BUSINESS_ID.test(String(value))) return `"${key}" must be a team or process id`;
  if (key === "pipeline.stages" && (!Array.isArray(value) || value.some((s) => !["grill", "skills", "docs"].includes(String(s))))) return `"${key}" entries must be grill | skills | docs`;
  // An unknown parent would silently drop every inherited check.
  const tiers = Object.entries((DEFAULTS.verify ?? {}) as Table).filter(([k, v]) => isTable(v) && k !== "low_risk").map(([k]) => k);
  if (/^verify\.[a-z_]+\.extends$/.test(key) && !tiers.includes(String(value))) return `"${key}" must be one of ${tiers.join(" | ")}`;
  const def = DEFAULT_KEYS[key];
  if (def !== undefined && typeof def !== typeof value) return `"${key}" must be a ${Array.isArray(def) ? "list" : typeof def}`;
  return undefined;
}

// Safety may only be tightened by the committed project layer. Ranks run from
// strictest (0) upwards; a project value ranked looser than the current one is
// dropped with a warning.
const PUSH_RANK = ["never", "ask", "allow"];

function tightens(key: string, current: Value, next: Value): boolean {
  if (key === "safety.push") return PUSH_RANK.indexOf(String(next)) <= PUSH_RANK.indexOf(String(current));
  if (key === RM_RF_KEY) return RM_RF_RANK.includes(String(next)) && RM_RF_RANK.indexOf(String(next)) <= RM_RF_RANK.indexOf(String(current));
  // branch.protected: a cloned repo may protect more branches, never fewer.
  if (key === PROTECTED_KEY) return Array.isArray(next) && (Array.isArray(current) ? current : []).every((b) => (next as Value[]).includes(b));
  // verify.max_review_rounds: 0 (no cap) is strictest; otherwise more rounds is stricter.
  if (key === ROUNDS_KEY) return next === 0 || (current !== 0 && Number(next) >= Number(current));
  // verify.low_risk: fewer low-risk paths, more exclusions, more owed checks, a lower line cap.
  if (LOW_RISK_KEYS.includes(key)) {
    const list = (v: Value): string[] => (Array.isArray(v) ? v.map(String) : []);
    if (key === "verify.low_risk.paths") return Array.isArray(next) && list(next).every((p) => list(current).includes(p));
    if (key === "verify.low_risk.trivial_max_lines") return Number(next) <= Number(current);
    return Array.isArray(next) && list(current).every((p) => list(next).includes(p));
  }
  // Plan 15 Part F: a share or a budget where lower is stricter and 0 (off, no cap) loosest.
  if (LOWER_STRICTER.includes(key)) return Number(next) > 0 && (Number(current) === 0 || Number(next) <= Number(current));
  const rank = key === "autonomy.level" ? LEVEL_RANK : key === PR_OPEN_KEY ? PR_OPEN_RANK : key === AFTER_MERGE_KEY ? AFTER_MERGE_RANK : key.startsWith("autonomy.actions.") ? ACTION_RANK : key === EVIDENCE_KEY ? EVIDENCE_RANK : key === VERIFY_MODE_KEY ? VERIFY_MODE_RANK : key === ENFORCEMENT_KEY ? ENFORCEMENT_RANK : undefined;
  // An unknown value (indexOf -1) never counts as tightening.
  if (rank) return rank.includes(String(next)) && rank.indexOf(String(next)) <= rank.indexOf(String(current));
  if (LOOSER_WHEN_ON.includes(key)) return next === false || current === true;
  if (typeof current === "boolean") return next === true || current === false;
  return true;
}

// Besides [safety], the keys the guard enforces: a committed workflow.toml (any
// cloned repo) may make these stricter, never looser.
const LEVEL_RANK = ["suggest", "propose", "act"];
const ACTION_RANK = ["never", "ask", "propose", "allow"];
const LOOSER_WHEN_ON = ["features.parallel_sessions", "features.worktrees", "pr.autofix"];
// Plan 15 Part F, each with its own order: pr.open ask before auto; context.force_at and
// orchestrator.max_usd lower before higher, 0 loosest; the booleans true before false.
const PR_OPEN_KEY = "pr.open";
const PR_OPEN_RANK = ["ask", "auto"];
// pr.after_merge: a cloned repo may go to deny, never to off.
const AFTER_MERGE_KEY = "pr.after_merge";
const AFTER_MERGE_RANK = ["deny", "ask", "off"];
const LOWER_STRICTER = ["context.force_at", "orchestrator.max_usd"];
const RM_RF_KEY = "safety.rm_rf";
const RM_RF_RANK = ["deny", "ask", "target"];
const PROTECTED_KEY = "branch.protected";
const TRUE_STRICTER = ["pr.required", "review.auto", "orchestrator.require_plan_mode", "orchestrator.review_docs_first"];
// A cloned repo may demand review evidence, never waive it.
const EVIDENCE_KEY = "verify.require_review_evidence";
const EVIDENCE_RANK = ["signed", "agent", "off"];
// A cloned repo may raise the review-round cap or turn it off, never lower it.
const ROUNDS_KEY = "verify.max_review_rounds";
// The low-risk lane waives every check: a cloned repo may narrow it, never widen it.
const LOW_RISK_KEYS = ["verify.low_risk.paths", "verify.low_risk.exclude", "verify.low_risk.run", "verify.low_risk.trivial_max_lines"];
// Likewise verify.mode: a cloned repo may go hard, never soft.
const VERIFY_MODE_KEY = "verify.mode";
const VERIFY_MODE_RANK = ["hard", "soft"];
// enforcement: a cloned repo may go strict, never relax what you set.
const ENFORCEMENT_KEY = "enforcement";
const ENFORCEMENT_RANK = ["strict", "custom", "relaxed"];
// The modes the enforcement preset sets, where no layer set the key itself.
export const ENFORCED_MODES = ["routing.mode", "verify.mode", "tdd.mode", "tokens.mode", "style.mode"];
// automation: what "auto" sets. "assisted" puts back the built-in (v1) value of each
// key, "manual" does too and stops tasks opening on their own. The preset acts as if
// its keys were written in the layer that set it, under that layer's own keys, so a
// committed workflow.toml can only tighten guardrails through it.
const AUTOMATION = "automation";
export const AUTOMATION_PRESET: Record<string, Value | (() => Value)> = {
  "routing.auto": "start",
  // Plan 15 Part I, softer gates: verify stays hard; routing, tdd, tokens, style and trail
  // only nudge. Context saving is enforced: suggest at 0.7, hold at 0.9.
  "verify.mode": "hard",
  "context.suggest_compact_at": [0.7],
  "context.force_at": 0.9,
  "features.parallel_sessions": true,
  "features.trail": () => onPath("trail"),
  // D28: the stronger model goes wherever mistakes cost most.
  "models.roles.implementer.trivial": "mid",
  "models.roles.implementer.standard": "mid",
  "models.roles.implementer.complex": "strong",
  "models.roles.implementer.critical": "strong",
  "models.roles.reviewer.trivial": "strong",
  "models.roles.reviewer.standard": "strong",
  "models.roles.reviewer.complex": "strong",
  "models.roles.reviewer.critical": "strong",
  "models.roles.second_opinion.critical": "mid",
  // One base for branching and PRs, detected; names enforced.
  "branch.base": "auto",
  "repo.protect.branch": "auto",
  "branch.enforce_names": true,
  "branch.fast_forward": true,
  // ADR 0002: only a reviewer subagent's signed verdict counts.
  "verify.require_review_evidence": "signed",
  // The guard holds unverified commits, so the Stop gate needn't loop 8 times.
  "verify.stop_block_cap": 3,
  // After 2 signed rounds without a pass, a reviewer stops holding the work and the owner decides.
  // Your own layers (global, local) can set any cap; a committed workflow.toml can only raise it.
  "verify.max_review_rounds": 2,
  // Commit and push to a convention-named feature branch without asking (guard.ts keeps the
  // base branch and force out); a PR still asks. A committed safety.push can only tighten this.
  "autonomy.actions.commit": "allow",
  "autonomy.actions.push": "allow",
  "safety.push": "allow",
  // D21 provisional caps, until the pilot run (D29) sets the defaults.
  "budgets.task.trivial": 1,
  "budgets.task.standard": 5,
  "budgets.task.complex": 15,
  "budgets.task.critical": 30,
  "budgets.daily_usd": 50,
  "budgets.max_turns": 200,
  // The audit's mod features are opt-in under auto (they move out to mods).
  "features.obsidian": false,
  "features.about_me": false,
  "features.advisor": false,
};

// Merged feature groups (plan 00): the group key sets each member, unless the same
// layer sets that member itself. `saw migrate` folds agreeing members into the group.
export const FEATURE_GROUPS: Record<string, string[]> = {
  "features.insights": ["features.retro", "features.metrics", "features.audit"],
  "features.context": ["features.style_hook", "features.compact_nudge", "features.budgets"],
  "features.recommend": ["features.skill_finder"],
};
// pipeline.stages entries and the toggles they replace.
export const STAGE_FEATURES: Record<string, string> = { grill: "features.grilling", skills: "features.task_skills", docs: "features.docs_step" };

// The member values one layer's group keys and pipeline.stages imply.
function groupValues(values: Record<string, Value>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [group, members] of Object.entries(FEATURE_GROUPS)) {
    const v = values[group];
    if (typeof v !== "boolean") continue;
    for (const m of members) if (!(m in values)) out[m] = v;
  }
  const stages = values["pipeline.stages"];
  if (Array.isArray(stages) && !validate("pipeline.stages", stages)) {
    for (const [stage, key] of Object.entries(STAGE_FEATURES)) if (!(key in values)) out[key] = stages.includes(stage);
  }
  return out;
}

// budgets.task.<tier> and budgets.max_turns for a headless run (0 = no cap).
export function taskBudget(config: Table, tier: string): { usd: number; turns: number } {
  const b = (config.budgets ?? {}) as { task?: Record<string, number>; max_turns?: number };
  return { usd: Number(b.task?.[tier] ?? 0), turns: Number(b.max_turns ?? 0) };
}

// budgets.daily_usd (0 = no cap).
export const dailyBudget = (config: Table): number => Number(((config.budgets ?? {}) as { daily_usd?: number }).daily_usd ?? 0);

const pathCache = new Map<string, boolean>();
// Whether a command is on PATH, without spawning it. Cached per PATH value.
export function onPath(name: string): boolean {
  const path = process.env.PATH ?? process.env.Path ?? "";
  const slot = name + "\0" + path;
  const hit = pathCache.get(slot);
  if (hit !== undefined) return hit;
  const win = process.platform === "win32";
  const exts = win ? ["", ".exe", ".cmd", ".bat", ".ps1"] : [""];
  const found = path.split(win ? ";" : ":").filter(Boolean).some((dir) => exts.some((ext) => existsSync(join(dir, name + ext))));
  pathCache.set(slot, found);
  return found;
}

function automationValues(level: Value): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [name, value] of Object.entries(AUTOMATION_PRESET)) {
    out[name] = level === "auto" ? (typeof value === "function" ? value() : value) : DEFAULT_KEYS[name]!;
  }
  if (level === "manual") out["routing.auto"] = "off";
  return out;
}

export const guarded = (key: string): boolean => key.startsWith("safety.") || key.startsWith("autonomy.") || LOOSER_WHEN_ON.includes(key) || key === PR_OPEN_KEY || key === AFTER_MERGE_KEY || LOWER_STRICTER.includes(key) || TRUE_STRICTER.includes(key) || key === EVIDENCE_KEY || key === VERIFY_MODE_KEY || key === ENFORCEMENT_KEY || key === ROUNDS_KEY || key === PROTECTED_KEY || LOW_RISK_KEYS.includes(key);
// Whether the project layer would ignore this value as looser than the default.
export const loosens = (key: string, value: Value): boolean => guarded(key) && key in DEFAULT_KEYS && !tightens(key, DEFAULT_KEYS[key]!, value);

export function parseValue(raw: string): Value {
  if (raw === "true" || raw === "false") return raw === "true";
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith("[")) return JSON.parse(raw) as Value;
  return raw;
}

export function resolve(cwd: string, overrides: Record<string, Value> = {}, paths = layerPaths(cwd)): Resolved {
  const flat: Record<string, Value> = { ...DEFAULT_KEYS };
  const sources: Record<string, Layer> = Object.fromEntries(Object.keys(flat).map((k) => [k, "default" as Layer]));
  const warnings: string[] = [];

  // The built-in automation level; SAW_AUTOMATION moves it (the test suite pins "assisted").
  const builtIn = process.env.SAW_AUTOMATION;
  if (builtIn && ENUMS[AUTOMATION]!.includes(builtIn)) flat[AUTOMATION] = builtIn;
  for (const [key, value] of Object.entries(automationValues(flat[AUTOMATION]!))) {
    if (value === flat[key]) continue;
    flat[key] = value;
    sources[key] = `automation=${flat[AUTOMATION]}`;
  }

  const globalValues = flatten(readToml(paths.global) ?? {});
  const projectValues = flatten(readToml(paths.project) ?? {});
  const localValues = flatten(readToml(paths.local) ?? {});
  // org.business, from the nearest layer that names one; resolved against ~/.saw.
  // The nearest layer that sets it decides, "" included (an opt-out).
  const businessId = [overrides, localValues, projectValues, globalValues].map((v) => v["org.business"]).find((v) => v !== undefined);
  let business: ReturnType<typeof businessFor> | undefined;
  if (typeof businessId === "string" && BUSINESS_ID.test(businessId)) {
    business = businessFor(cwd, businessId, dirname(paths.global));
    if (business.warning) warnings.push(business.warning);
  }
  const layers: [Layer, Record<string, Value>][] = [
    ["global", globalValues],
    ["business", business?.values ?? {}],
    ["project", projectValues],
    ["local", localValues],
    ["override", overrides],
  ];

  for (const [layer, values] of layers) {
    const level = values[AUTOMATION];
    if (level !== undefined && !validate(AUTOMATION, level)) {
      const skipped: string[] = [];
      for (const [key, value] of Object.entries(automationValues(level))) {
        if (key in values) continue;
        if (layer === "project" && guarded(key) && !tightens(key, flat[key]!, value)) {
          skipped.push(key);
          continue;
        }
        flat[key] = value;
        sources[key] = `automation=${level}`;
      }
      if (skipped.length) warnings.push(`project: workflow.toml sets automation = "${level}", which can't loosen ${skipped.join(", ")} (kept)`);
    }
    for (const [key, value] of Object.entries(groupValues(values))) {
      if (layer === "project" && guarded(key) && !tightens(key, flat[key]!, value)) continue;
      flat[key] = value;
      sources[key] = layer;
    }
    for (const [key, value] of Object.entries(values)) {
      const problem = validate(key, value);
      if (problem) {
        warnings.push(`${layer}: ${problem} (ignored)`);
        continue;
      }
      if (key === "safety.deny" && layer === "project" && Array.isArray(value)) {
        // The project may add to the deny-list, never remove from it.
        const current = (flat[key] as Value[]) ?? [];
        flat[key] = [...new Set([...current, ...value])];
        sources[key] = layer;
        continue;
      }
      if (layer === "project" && guarded(key) && !tightens(key, flat[key]!, value)) {
        warnings.push(`project: workflow.toml tries to weaken ${key} to ${JSON.stringify(value)}; set it in ~/.saw/config.toml or workflow.local.toml instead (ignored)`);
        continue;
      }
      flat[key] = value;
      sources[key] = layer;
    }
  }

  const preset = flat[ENFORCEMENT_KEY];
  if (preset === "strict" || preset === "relaxed") {
    for (const key of ENFORCED_MODES) {
      // Plan 15 Part I: it fills only a mode no layer (or --set) chose.
      if (sources[key] !== "default" && !sources[key]!.startsWith("automation=")) continue;
      flat[key] = preset === "strict" ? "hard" : "soft";
      sources[key] = `enforcement=${preset}`;
    }
  }

  // An invalid nearest org.business means no business: it doesn't fall back to a lower
  // layer's id, which the org scopes would then use (T4).
  if (businessId !== undefined && !(typeof businessId === "string" && BUSINESS_ID.test(businessId))) flat["org.business"] = "";
  const config: Table = {};
  for (const [key, value] of Object.entries(flat)) setPath(config, key, value);
  return business?.path ? { config, sources, warnings, business: business.path } : { config, sources, warnings };
}

// Safety values looser than the built-in defaults, for doctor and show.
export function weakenedSafety(resolved: Resolved): string[] {
  const flat = flatten(resolved.config);
  return Object.keys(DEFAULT_KEYS)
    .filter((k) => k.startsWith("safety.") && k !== "safety.deny")
    .filter((k) => !tightens(k, DEFAULT_KEYS[k]!, flat[k]!))
    .map((k) => `${k} = ${JSON.stringify(flat[k])} (from ${resolved.sources[k]})`);
}

// The branch PRs target: repo.protect.branch, or main; "auto" follows branch.base
// (itself detected when "auto").
export function baseBranch(config: Table, cwd = process.cwd()): string {
  const protect = ((config.repo ?? {}) as { protect?: { branch?: string } }).protect?.branch || "main";
  return protect === "auto" ? branchSettings(config, cwd).base : protect;
}

// Resolves a configured path, or undefined if it escapes the project (a
// committed workflow.toml must not be able to write elsewhere).
export function inside(cwd: string, path: string): string | undefined {
  const full = resolvePath(cwd, path);
  const rel = relative(resolvePath(cwd), full);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? full : undefined;
}

export interface LayerRow {
  key: string;
  value: Value;
  source: Layer;
  global?: Value;
  project?: Value;
  local?: Value;
}

// Every key with its value in each settings layer, for saw config show --layers.
export function layerValues(cwd: string, resolved: Resolved, paths = layerPaths(cwd)): LayerRow[] {
  const g = flatten(readToml(paths.global) ?? {});
  const p = flatten(readToml(paths.project) ?? {});
  const l = flatten(readToml(paths.local) ?? {});
  return Object.entries(flatten(resolved.config)).map(([key, value]) => ({
    key, value, source: resolved.sources[key]!, global: g[key], project: p[key], local: l[key],
  }));
}

export interface WriteResult {
  ok: boolean;
  problem?: string;
  warning?: string;
}

// The one place a setting is validated and written to a layer file: `saw config set|unset`
// and the dashboard both come through here. A value of undefined unsets the key.
export function writeSetting(path: string, scope: string, key: string, value: Value | undefined): WriteResult {
  const text = readIfExists(path) ?? "";
  const table: Table = readToml(path) ?? {};
  let warning: string | undefined;
  if (value !== undefined) {
    const problem = validate(key, value);
    if (problem) return { ok: false, problem };
    if (scope === "project" && loosens(key, value)) {
      warning = `a committed workflow.toml can only tighten ${key}; weakening it there is ignored`;
    }
    setPath(table, key, value);
  } else if (!unsetPath(table, key)) {
    return { ok: false, problem: `${key} is not set in ${path}` };
  }
  mkdirSync(join(path, ".."), { recursive: true });
  // In place where possible, so the file's comments survive.
  writeFileSync(path, patchToml(text, key, value, table) ?? stringifyToml(table));
  return warning ? { ok: true, warning } : { ok: true };
}
