// saw role list|show|new, saw team list|show, saw process show, saw org lint (plan 01).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { validateProcess } from "./process";
import { ID, roleTemplate } from "./role";
import { escapes } from "./identity";
import { loadOrg } from "./scope";
import { standup } from "./standup";

export const ORG_USAGE = `  role list | show <id> | new <id>  roles from the project, business, ~/.saw and built-in scopes (nearest wins by id)
  team list | show <id>              teams/<id>.toml: members, lead, process
  process show <id>                  processes/<id>.toml: stages, gates and transitions
  org lint                           check every role, team and process file, and each process graph
  org standup                        done, in progress, blocked and waiting on you, from the board and threads`;

// Problems across every scope's org files, one line each.
export function orgLint(cwd: string, config: Table, home?: string): string[] {
  const org = home === undefined ? loadOrg(cwd, config) : loadOrg(cwd, config, home);
  const problems = [...org.problems];
  const roles = new Set(org.roles.keys());
  for (const chain of org.roles.values()) {
    for (const f of chain.files) {
      for (const g of f.role.paths?.write ?? []) if (escapes(g)) problems.push(`${f.path}: role ${chain.id}: paths.write "${g}" leaves the project (ignored)`);
    }
  }
  for (const [id, t] of org.teams) {
    for (const m of t.value.members) if (!roles.has(m)) problems.push(`${t.path}: team ${id}: unknown member "${m}"`);
    if (!t.value.members.includes(t.value.lead)) problems.push(`${t.path}: team ${id}: lead "${t.value.lead}" isn't one of its members`);
    if (!org.processes.has(t.value.process)) problems.push(`${t.path}: team ${id}: unknown process "${t.value.process}"`);
  }
  for (const [, p] of org.processes) for (const line of validateProcess(p.value, roles)) problems.push(`${p.path}: ${line}`);
  // Every consumes needs a role that produces it (plan 04).
  const produced = new Set([...org.roles.values()].flatMap((c) => c.role.produces ?? []));
  for (const chain of org.roles.values()) {
    for (const need of chain.role.consumes ?? []) if (!produced.has(need)) problems.push(`${chain.files[0]!.path}: role ${chain.id}: consumes "${need}", which no role produces`);
  }
  return problems;
}

export function orgCommand(command: string, sub: string | undefined, key: string | undefined, cwd: string, config: Table): number {
  const fail = (m: string): number => {
    console.error(`saw: ${m}`);
    return 1;
  };
  const org = loadOrg(cwd, config);
  const where = (path: string): string => {
    const rel = relative(cwd, path);
    return rel.startsWith("..") ? path : rel;
  };
  if (command === "org" && sub === "lint") {
    const problems = orgLint(cwd, config);
    for (const p of problems) console.log(p);
    console.log(problems.length ? `org: ${problems.length} problem(s)` : `org: ok (${org.roles.size} roles, ${org.teams.size} teams, ${org.processes.size} processes)`);
    return problems.length ? 1 : 0;
  }
  if (command === "org" && sub === "standup") {
    for (const line of standup(cwd, config).lines) console.log(line);
    return 0;
  }
  if (command === "role" && (sub === "list" || !sub)) {
    for (const chain of org.roles.values()) console.log(`${chain.id.padEnd(24)} ${(chain.role.title ?? "").padEnd(28)} ${chain.files.map((f) => f.scope).join(" > ")}`);
    return 0;
  }
  if (command === "role" && sub === "show" && key) {
    const chain = org.roles.get(key);
    if (!chain) return fail(`no role "${key}" (saw role list)`);
    for (const f of chain.files) console.log(`# ${f.scope}: ${where(f.path)}`);
    console.log(readFileSync(chain.files[0]!.path, "utf8").trimEnd());
    return 0;
  }
  if (command === "role" && sub === "new" && key) {
    if (!ID.test(key)) return fail(`role id must match ${ID.source}`);
    const path = join(cwd, "roles", `${key}.md`);
    mkdirSync(join(cwd, "roles"), { recursive: true });
    try {
      // wx: create only, so an existing role file is never overwritten (no check-then-write race).
      writeFileSync(path, roleTemplate(key), { flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return fail(`${where(path)} already exists`);
      throw e;
    }
    console.log(`wrote ${where(path)}; edit its duties and grants, then run saw org lint`);
    return 0;
  }
  if (command === "team" && (sub === "list" || !sub)) {
    for (const [id, t] of org.teams) console.log(`${id.padEnd(24)} lead ${t.value.lead.padEnd(16)} process ${t.value.process}  (${t.scope})`);
    return 0;
  }
  if (command === "team" && sub === "show" && key) {
    const t = org.teams.get(key);
    if (!t) return fail(`no team "${key}" (saw team list)`);
    console.log(`# ${t.scope}: ${where(t.path)}`);
    console.log(readFileSync(t.path, "utf8").trimEnd());
    return 0;
  }
  if (command === "process" && sub === "show" && key) {
    const p = org.processes.get(key);
    if (!p) return fail(`no process "${key}"`);
    console.log(`${p.value.id}${p.value.title ? ` — ${p.value.title}` : ""}  (${p.scope}: ${where(p.path)})`);
    for (const [name, s] of Object.entries(p.value.stages)) {
      console.log(`  ${name.padEnd(12)} owner ${s.owner.padEnd(14)} gate ${(s.gate ?? "none").padEnd(20)} next ${(s.next ?? []).join(", ") || "-"}${s.tiers ? `  tiers ${s.tiers.join(", ")}` : ""}`);
    }
    return 0;
  }
  return fail(`usage:\n${ORG_USAGE}`);
}
