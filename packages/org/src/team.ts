// Team files (plan 01): teams/<id>.toml names member roles, a lead and a process.

import { parseToml } from "../../../cli/src/core-api";
import { checkId, checkSize, unknownKeys } from "./role";

export interface Team {
  id: string;
  title?: string;
  members: string[];
  lead: string;
  process: string;
  // The team's daily spend cap across its roles (plan 03); unset or 0: none.
  budget_usd?: number;
}

export const TEAM_KEYS = ["id", "title", "members", "lead", "process", "budget_usd"] as const;

export function parseTeam(text: string, fileId?: string): Team {
  checkSize(text);
  const data = parseToml(text) as Record<string, unknown>;
  unknownKeys(data, TEAM_KEYS);
  const id = checkId("team", data.id, fileId);
  if (!Array.isArray(data.members) || !data.members.every((m) => typeof m === "string")) throw new Error("members must be a list of role ids");
  for (const k of ["lead", "process"] as const) if (typeof data[k] !== "string" || !data[k]) throw new Error(`${k} must be a role or process id`);
  if (data.title !== undefined && typeof data.title !== "string") throw new Error("title must be a string");
  if (data.budget_usd !== undefined && (typeof data.budget_usd !== "number" || !(data.budget_usd >= 0))) throw new Error("budget_usd must be a number, 0 or more");
  return { id, title: data.title as string | undefined, ...(data.budget_usd !== undefined ? { budget_usd: data.budget_usd as number } : {}), members: data.members as string[], lead: data.lead as string, process: data.process as string };
}
