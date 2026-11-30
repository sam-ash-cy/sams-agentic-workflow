// Process files (plan 01): processes/<id>.toml. Stages and their transitions are data;
// validateProcess checks the graph (every stage reachable, every owner a known role,
// every next a known stage, and no cycle that could loop without a gate).

import { parseToml } from "../../../cli/src/core-api";
import { checkId, checkSize, ID, unknownKeys } from "./role";

export interface Stage {
  owner: string;
  requires?: string[];
  produces?: string[];
  gate?: string;
  next?: string[];
  tiers?: string[];
}

export interface Process {
  id: string;
  title?: string;
  start?: string;
  stages: Record<string, Stage>;
}

export const MAX_STAGES = 100;
export const PROCESS_KEYS = ["id", "title", "start", "stages"] as const;
export const STAGE_KEYS = ["owner", "requires", "produces", "gate", "next", "tiers"] as const;
// check:<name> (a [checks] command), review:<role>, human, none.
export const GATE = /^(check:[a-z0-9_:-]+|review:[a-z][a-z0-9-]*|human|none)$/;
const TIER_NAMES = ["trivial", "standard", "complex", "critical"];

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

export function parseProcess(text: string, fileId?: string): Process {
  checkSize(text);
  const data = parseToml(text) as Record<string, unknown>;
  unknownKeys(data, PROCESS_KEYS);
  const id = checkId("process", data.id, fileId);
  const raw = data.stages;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("stages must be a table of [stages.<name>]");
  const names = Object.keys(raw);
  if (!names.length) throw new Error("a process needs at least one stage");
  if (names.length > MAX_STAGES) throw new Error(`a process may have at most ${MAX_STAGES} stages`);
  const stages: Record<string, Stage> = {};
  for (const name of names) {
    if (!ID.test(name)) throw new Error(`stage name "${name}" must match ${ID.source}`);
    const s = (raw as Record<string, unknown>)[name] as Record<string, unknown>;
    if (typeof s !== "object" || s === null || Array.isArray(s)) throw new Error(`stages.${name} must be a table`);
    unknownKeys(s, STAGE_KEYS, `stages.${name}.`);
    if (typeof s.owner !== "string" || !s.owner) throw new Error(`stages.${name}.owner must be a role id`);
    for (const k of ["requires", "produces", "next", "tiers"] as const) {
      if (s[k] !== undefined && !isList(s[k])) throw new Error(`stages.${name}.${k} must be a list of strings`);
    }
    if (s.gate !== undefined && (typeof s.gate !== "string" || !GATE.test(s.gate))) throw new Error(`stages.${name}.gate must be check:<name>, review:<role>, human or none`);
    const bad = (s.tiers as string[] | undefined)?.find((t) => !TIER_NAMES.includes(t));
    if (bad) throw new Error(`stages.${name}.tiers: unknown tier "${bad}"`);
    stages[name] = s as unknown as Stage;
  }
  if (data.start !== undefined && (typeof data.start !== "string" || !(data.start in stages))) throw new Error(`start must name one of the stages`);
  if (data.title !== undefined && typeof data.title !== "string") throw new Error("title must be a string");
  return { id, title: data.title as string | undefined, start: data.start as string | undefined, stages };
}

const gated = (s: Stage | undefined): boolean => !!s?.gate && s.gate !== "none";

// Problems with the graph, one line each; [] when it is sound. owners: the role ids
// that exist in some scope.
export function validateProcess(p: Process, owners: Set<string>): string[] {
  const problems: string[] = [];
  const names = Object.keys(p.stages);
  for (const [name, s] of Object.entries(p.stages)) {
    if (!owners.has(s.owner)) problems.push(`stage ${name}: unknown owner "${s.owner}"`);
    const reviewer = s.gate?.startsWith("review:") ? s.gate.slice(7) : undefined;
    if (reviewer && !owners.has(reviewer)) problems.push(`stage ${name}: gate names unknown role "${reviewer}"`);
    for (const n of s.next ?? []) if (!(n in p.stages)) problems.push(`stage ${name}: next names unknown stage "${n}"`);
  }
  // Reachable from the start (the first stage unless start says otherwise); iterative, once per stage.
  const start = p.start ?? names[0]!;
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    for (const n of p.stages[queue.shift()!]?.next ?? []) {
      if (n in p.stages && !seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  for (const name of names) if (!seen.has(name)) problems.push(`stage ${name}: unreachable from ${start}`);
  // A cycle made only of ungated stages could loop forever: find one by DFS over the
  // ungated subgraph (iterative, colour-marked, so each stage is visited once).
  const colour = new Map<string, 1 | 2>();
  for (const root of names) {
    if (colour.has(root) || gated(p.stages[root])) continue;
    const stack: { name: string; i: number }[] = [{ name: root, i: 0 }];
    const path: string[] = [root];
    colour.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const next = (p.stages[top.name]?.next ?? []).filter((n) => n in p.stages && !gated(p.stages[n]));
      if (top.i >= next.length) {
        colour.set(top.name, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const n = next[top.i++]!;
      if (colour.get(n) === 1) {
        const loop = [...path.slice(path.indexOf(n)), n];
        problems.push(`cycle ${loop.join(" -> ")} has no gate on any stage`);
        continue;
      }
      if (colour.has(n)) continue;
      colour.set(n, 1);
      stack.push({ name: n, i: 0 });
      path.push(n);
    }
  }
  return problems;
}
