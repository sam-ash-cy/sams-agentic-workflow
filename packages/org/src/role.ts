// Role files (plan 01): roles/<id>.md with YAML frontmatter, so a role file is also a
// valid Claude Code agent file. Unknown keys are rejected, not ignored: a typo in a
// grant must not silently fall back to something looser.

export const ID = /^[a-z][a-z0-9-]{0,63}$/;
// A role or team or process file bigger than this is refused (T6).
export const MAX_BYTES = 64 * 1024;
export const RUNNERS = ["subagent", "session", "worktree", "claude-cloud", "github-actions", "worker"] as const;
// auto is the same as allow; a role can only ever narrow what the layers grant.
export const LEVELS = ["never", "ask", "propose", "allow", "auto"] as const;
// The autonomy actions saw guard knows, plus send_message (the bus, plan 02).
export const ROLE_ACTIONS = ["commit", "push", "open_pr", "add_dependency", "self_improve", "edit_global", "spawn_sessions", "send_message"] as const;
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export interface Role {
  id: string;
  title?: string;
  description?: string;
  team?: string;
  reports_to?: string;
  model?: string;
  effort?: string;
  runner?: (typeof RUNNERS)[number];
  tools?: string[];
  subscribes?: string[];
  produces?: string[];
  consumes?: string[];
  connectors?: Record<string, string[]>;
  paths?: { write?: string[]; read?: string[] };
  autonomy?: Record<string, string>;
  budget?: { tokens_per_item?: number; usd_per_day?: number };
  // The most of this role's agents running at once (plan 03). Unset: only org.max_concurrent.
  max_concurrent?: number;
  // Claude Code agent keys, so agents/*.md double as role files (plan 04): name must be
  // the id, maxTurns caps the agent's turns, and role (read here as phase) is the
  // [models] phase that saw agents sync reads.
  name?: string;
  maxTurns?: number;
  phase?: string;
  disallowedTools?: string[];
  body: string;
}

// Each frontmatter key and the shape it must have. description and tools are Claude
// Code agent keys, accepted so a role file can double as an agent file.
const STRING_KEYS = ["id", "title", "description", "team", "reports_to", "model"] as const;
const LIST_KEYS = ["tools", "subscribes", "produces", "consumes"] as const;
export const ROLE_KEYS = [...STRING_KEYS, "effort", "runner", ...LIST_KEYS, "connectors", "paths", "autonomy", "budget", "max_concurrent", "name", "maxTurns", "role", "disallowedTools"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

export function checkSize(text: string): void {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new Error(`file is over 64 KB`);
}

// The id rule, and that the file is named after it (roles/qa.md holds id: qa).
export function checkId(kind: string, id: unknown, fileId?: string): string {
  if (typeof id !== "string" || !ID.test(id)) throw new Error(`${kind} id must match ${ID.source}`);
  if (fileId !== undefined && id !== fileId) throw new Error(`${kind} id "${id}" doesn't match its file name "${fileId}"`);
  return id;
}

export function unknownKeys(table: Record<string, unknown>, allowed: readonly string[], prefix = ""): void {
  for (const k of Object.keys(table)) if (!allowed.includes(k)) throw new Error(`unknown key "${prefix}${k}"`);
}

function split(text: string): { front: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!m) throw new Error("no YAML frontmatter (--- ... ---) at the top of the file");
  return { front: m[1]!, body: m[2] ?? "" };
}

export function parseRole(text: string, fileId?: string): Role {
  checkSize(text);
  const { front, body } = split(text);
  let data: unknown;
  try {
    data = Bun.YAML.parse(front);
  } catch (e) {
    throw new Error(`frontmatter isn't valid YAML: ${(e as Error).message}`);
  }
  if (!isObject(data)) throw new Error("frontmatter must be a YAML mapping");
  unknownKeys(data, ROLE_KEYS);
  const role: Role = { id: checkId("role", data.id, fileId), body };
  for (const k of STRING_KEYS.slice(1)) {
    if (data[k] === undefined) continue;
    if (typeof data[k] !== "string") throw new Error(`${k} must be a string`);
    role[k] = data[k] as string;
  }
  if (data.effort !== undefined) {
    if (!(EFFORT_LEVELS as readonly unknown[]).includes(data.effort)) throw new Error(`effort must be one of ${EFFORT_LEVELS.join(" | ")}`);
    role.effort = data.effort as string;
  }
  if (data.runner !== undefined) {
    if (!(RUNNERS as readonly unknown[]).includes(data.runner)) throw new Error(`runner must be one of ${RUNNERS.join(" | ")}`);
    role.runner = data.runner as Role["runner"];
  }
  for (const k of LIST_KEYS) {
    if (data[k] === undefined) continue;
    // Claude Code also writes tools as one comma-separated string.
    if (k === "tools" && typeof data[k] === "string") {
      role.tools = (data[k] as string).split(",").map((s) => s.trim()).filter(Boolean);
      continue;
    }
    if (!isStringList(data[k])) throw new Error(`${k} must be a list of strings`);
    role[k] = data[k] as string[];
  }
  if (data.connectors !== undefined) {
    if (!isObject(data.connectors) || !Object.values(data.connectors).every(isStringList)) throw new Error("connectors must map each connector to a list of scopes");
    role.connectors = data.connectors as Record<string, string[]>;
  }
  if (data.paths !== undefined) {
    if (!isObject(data.paths)) throw new Error("paths must be a mapping with write and read");
    unknownKeys(data.paths, ["write", "read"], "paths.");
    for (const k of ["write", "read"] as const) {
      if (data.paths[k] !== undefined && !isStringList(data.paths[k])) throw new Error(`paths.${k} must be a list of globs`);
    }
    role.paths = data.paths as Role["paths"];
  }
  if (data.autonomy !== undefined) {
    if (!isObject(data.autonomy)) throw new Error("autonomy must map actions to levels");
    for (const [action, level] of Object.entries(data.autonomy)) {
      if (!(ROLE_ACTIONS as readonly string[]).includes(action)) throw new Error(`autonomy.${action}: unknown action (one of ${ROLE_ACTIONS.join(", ")})`);
      if (!(LEVELS as readonly unknown[]).includes(level)) throw new Error(`autonomy.${action} must be one of ${LEVELS.join(" | ")}`);
    }
    role.autonomy = data.autonomy as Record<string, string>;
  }
  if (data.budget !== undefined) {
    if (!isObject(data.budget)) throw new Error("budget must be a mapping");
    unknownKeys(data.budget, ["tokens_per_item", "usd_per_day"], "budget.");
    for (const [k, v] of Object.entries(data.budget)) {
      if (typeof v !== "number" || !(v >= 0)) throw new Error(`budget.${k} must be a number, 0 or more`);
    }
    role.budget = data.budget as Role["budget"];
  }
  if (data.max_concurrent !== undefined) {
    if (!Number.isInteger(data.max_concurrent) || (data.max_concurrent as number) < 1) throw new Error("max_concurrent must be a whole number, 1 or more");
    role.max_concurrent = data.max_concurrent as number;
  }
  if (data.disallowedTools !== undefined) {
    const v = data.disallowedTools;
    if (typeof v === "string") role.disallowedTools = v.split(",").map((s) => s.trim()).filter(Boolean);
    else if (isStringList(v)) role.disallowedTools = v;
    else throw new Error("disallowedTools must be a list of tools");
  }
  if (data.name !== undefined) {
    if (data.name !== role.id) throw new Error(`name "${String(data.name)}" must be the role id "${role.id}"`);
    role.name = role.id;
  }
  if (data.maxTurns !== undefined) {
    if (!Number.isInteger(data.maxTurns) || (data.maxTurns as number) < 1) throw new Error("maxTurns must be a whole number, 1 or more");
    role.maxTurns = data.maxTurns as number;
  }
  if (data.role !== undefined) {
    if (typeof data.role !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(data.role)) throw new Error("role (the [models] phase) must be a phase name such as review");
    role.phase = data.role;
  }
  return role;
}

// The file `saw role new <id>` writes.
export function roleTemplate(id: string): string {
  return `---
id: ${id}
title: ${id.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")}
description: What this role does, in one line (Claude Code shows it when picking an agent).
runner: session
# Grants can only narrow what your settings layers allow (saw explain autonomy.actions.<action>).
autonomy: { commit: ask, push: ask }
paths: { write: ["**"], read: ["**"] }
---
Duties, standards and handoff rules, in prose.
`;
}
