// JSON Schemas for role frontmatter, team and process files (packages/org/schema/*.schema.json),
// built from the parsers' own key lists so they can't drift (org-kernel.test.ts).

import { GATE, PROCESS_KEYS, STAGE_KEYS } from "./process";
import { EFFORT_LEVELS, ID, LEVELS, ROLE_ACTIONS, RUNNERS } from "./role";
import { TEAM_KEYS } from "./team";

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
  };
  return { $schema: DRAFT, title: "saw role file frontmatter", type: "object", required: ["id"], additionalProperties: false, properties };
}

export function teamSchema(): Schema {
  const properties: Schema = { id, title: str, members: list, lead: str, process: str };
  if (Object.keys(properties).join() !== TEAM_KEYS.join()) throw new Error("teamSchema is out of date with TEAM_KEYS");
  return { $schema: DRAFT, title: "saw team file", type: "object", required: ["id", "members", "lead", "process"], additionalProperties: false, properties };
}

export function processSchema(): Schema {
  const stage: Schema = {
    type: "object",
    required: ["owner"],
    additionalProperties: false,
    properties: { owner: str, requires: list, produces: list, gate: { type: "string", pattern: GATE.source }, next: list, tiers: { type: "array", items: { enum: ["trivial", "standard", "complex", "critical"] } } },
  };
  if (Object.keys(stage.properties as Schema).join() !== STAGE_KEYS.join()) throw new Error("processSchema is out of date with STAGE_KEYS");
  const properties: Schema = { id, title: str, start: str, stages: { type: "object", maxProperties: 100, additionalProperties: stage } };
  if (Object.keys(properties).join() !== PROCESS_KEYS.join()) throw new Error("processSchema is out of date with PROCESS_KEYS");
  return { $schema: DRAFT, title: "saw process file", type: "object", required: ["id", "stages"], additionalProperties: false, properties };
}
