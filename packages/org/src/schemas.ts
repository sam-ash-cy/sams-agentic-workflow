// JSON Schemas for role frontmatter, team and process files (packages/org/schema/*.schema.json),
// built from the parsers' own key lists so they can't drift (org-kernel.test.ts).

import { GATE, PROCESS_KEYS, STAGE_KEYS } from "./process";
import { EFFORT_LEVELS, ID, LEVELS, ROLE_ACTIONS, RUNNERS } from "./role";
import { TEAM_KEYS } from "./team";
import { ITEM_ID, KINDS, STATES } from "./board";
import { MAX_BODY, MESSAGE_ID, TRUST, TYPES } from "./bus";
import { THREAD_ID } from "./transport-fs";

type Schema = Record<string, unknown>;

const DRAFT = "https://json-schema.org/draft/2020-12/schema";
const id: Schema = { type: "string", pattern: ID.source };
const str: Schema = { type: "string" };
const list: Schema = { type: "array", items: { type: "string" } };

export function roleSchema(): Schema {
  const properties: Schema = {
    id,
    title: str,
    description: str,
    team: str,
    reports_to: str,
    model: str,
    effort: { enum: [...EFFORT_LEVELS] },
    runner: { enum: [...RUNNERS] },
    tools: { oneOf: [list, str] },
    subscribes: list,
    produces: list,
    consumes: list,
    connectors: { type: "object", additionalProperties: list },
    paths: { type: "object", additionalProperties: false, properties: { write: list, read: list } },
    autonomy: { type: "object", additionalProperties: false, properties: Object.fromEntries(ROLE_ACTIONS.map((a) => [a, { enum: [...LEVELS] }])) },
    budget: { type: "object", additionalProperties: false, properties: { tokens_per_item: { type: "number", minimum: 0 }, usd_per_day: { type: "number", minimum: 0 } } },
    max_concurrent: { type: "integer", minimum: 1 },
    name: id,
    maxTurns: { type: "integer", minimum: 1 },
    role: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
    disallowedTools: { oneOf: [list, str] },
  };
  return { $schema: DRAFT, title: "saw role file frontmatter", type: "object", required: ["id"], additionalProperties: false, properties };
}

export function teamSchema(): Schema {
  const properties: Schema = { id, title: str, members: list, lead: str, process: str, budget_usd: { type: "number", minimum: 0 } };
  if (Object.keys(properties).join() !== TEAM_KEYS.join()) throw new Error("teamSchema is out of date with TEAM_KEYS");
  return { $schema: DRAFT, title: "saw team file", type: "object", required: ["id", "members", "lead", "process"], additionalProperties: false, properties };
}

export function processSchema(): Schema {
  const stage: Schema = {
    type: "object",
    required: ["owner"],
    additionalProperties: false,
    properties: { owner: str, requires: list, produces: list, gate: { type: "string", pattern: GATE.source }, next: list, tiers: { type: "array", items: { enum: ["trivial", "standard", "complex", "critical"] } }, owners: { type: "object", additionalProperties: false, properties: Object.fromEntries(["trivial", "standard", "complex", "critical"].map((t) => [t, str])) } },
  };
  if (Object.keys(stage.properties as Schema).join() !== STAGE_KEYS.join()) throw new Error("processSchema is out of date with STAGE_KEYS");
  const properties: Schema = { id, title: str, start: str, stages: { type: "object", maxProperties: 100, additionalProperties: stage } };
  if (Object.keys(properties).join() !== PROCESS_KEYS.join()) throw new Error("processSchema is out of date with PROCESS_KEYS");
  return { $schema: DRAFT, title: "saw process file", type: "object", required: ["id", "stages"], additionalProperties: false, properties };
}

// A board item (.saw/org/board/<id>.json, plan 02).
export function itemSchema(): Schema {
  const evidence: Schema = { type: "object", required: ["check", "result", "at"], additionalProperties: false, properties: { check: str, result: { enum: ["pass", "fail"] }, at: str, by: str } };
  const nullable = (s: Schema): Schema => ({ oneOf: [s, { type: "null" }] });
  const properties: Schema = {
    id: { type: "string", pattern: ITEM_ID.source },
    rev: { type: "integer", minimum: 1 },
    kind: { enum: Object.keys(KINDS) },
    parent: nullable({ type: "string", pattern: ITEM_ID.source }),
    title: { type: "string", minLength: 1, maxLength: 200 },
    process: str,
    stage: str,
    owner: str,
    priority: { type: "integer", minimum: 0, maximum: 9 },
    state: { enum: [...STATES] },
    accept: list,
    artifacts: { type: "object", additionalProperties: str },
    evidence: { type: "array", items: evidence },
    budget: { type: "object", additionalProperties: false, properties: { tokens: { type: "number", minimum: 0 }, usd: { type: "number", minimum: 0 } } },
    claimed_by: nullable(str),
    lease_until: nullable(str),
    created: str,
    updated: str,
  };
  const required = Object.keys(properties);
  // Plan 04, optional: the tier that picks the item's stages, and its rework loops so far.
  properties.tier = { enum: ["trivial", "standard", "complex", "critical"] };
  properties.rework = { type: "integer", minimum: 0 };
  return { $schema: DRAFT, title: "saw board item", type: "object", required, additionalProperties: false, properties };
}

// A bus message: one line of a thread file (.saw/org/threads/<thread>.jsonl, plan 02).
export function messageSchema(): Schema {
  const properties: Schema = {
    id: { type: "string", pattern: MESSAGE_ID.source },
    ts: str,
    thread: { type: "string", pattern: THREAD_ID.source },
    item: { type: "string", pattern: ITEM_ID.source },
    from: str,
    to: { type: "string", pattern: "^(human|team:[a-z][a-z0-9-]*|topic:[a-z][a-z0-9-]*|[a-z][a-z0-9-]*)$" },
    type: { enum: [...TYPES] },
    trust: { enum: [...TRUST] },
    body: { type: "string", minLength: 1, maxLength: MAX_BODY },
    artifacts: list,
    needs_ack: { type: "boolean" },
    architectural: { type: "boolean" },
  };
  return { $schema: DRAFT, title: "saw bus message", type: "object", required: ["id", "ts", "thread", "from", "to", "type", "trust", "body", "artifacts", "needs_ack"], additionalProperties: false, properties };
}
