// Where org files come from (plan 01): project, business, global (~/.saw) and the
// built-in templates, nearest first. A role id found in several scopes keeps every
// file: the nearest supplies the prose and model, and guard intersects all of their
// grants (T2), so a cloned repo's role can only narrow yours.

import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { businessFor } from "../../../cli/src/core-api";
import type { Table } from "../../../cli/src/core-api";
import { parseProcess, type Process } from "./process";
import { ID, MAX_BYTES, parseRole, type Role } from "./role";
import { parseTeam, type Team } from "./team";

export type Scope = "project" | "business" | "global" | "builtin";

export interface Found<T> {
  scope: Scope;
  path: string;
  value: T;
}

export interface RoleChain {
  id: string;
  // The nearest scope's role.
  role: Role;
  // Every scope's file for this id, nearest first.
  files: { scope: Scope; path: string; role: Role }[];
}

export interface Org {
  roles: Map<string, RoleChain>;
  teams: Map<string, Found<Team>>;
  processes: Map<string, Found<Process>>;
  // Files that couldn't be read, one line each (saw org lint).
  problems: string[];
  // Role ids with a file that couldn't be read in some scope. Guard fails closed on
  // these: dropping a broken narrowing file would leave only the looser ones.
  brokenRoles: Set<string>;
}

const PLUGIN_ROOT = join(import.meta.dir, "..", "..", "..");
export const BUILTIN_DIR = join(PLUGIN_ROOT, "packages", "org", "templates");

const defaultHome = (): string => process.env.SAW_HOME ?? join(homedir(), ".saw");

export const PACKS_DIR = join(BUILTIN_DIR, "packs");
// The plugin's agents/*.md are role files too (plan 04): built-in roles, nothing else.
export const AGENTS_DIR = join(PLUGIN_ROOT, "agents");

export interface ScopeDir {
  scope: Scope;
  dir: string;
  // Where this dir keeps its roles, when it isn't <dir>/roles; set with rolesOnly for agents/.
  rolesDir?: string;
  rolesOnly?: boolean;
}

export function orgScopes(cwd: string, config: Table, home = defaultHome()): ScopeDir[] {
  const scopes: ScopeDir[] = [{ scope: "project", dir: cwd }];
  const id = String(((config.org ?? {}) as { business?: string }).business ?? "");
  const business = id ? businessFor(cwd, id, home) : undefined;
  if (business?.dir) scopes.push({ scope: "business", dir: business.dir });
  scopes.push({ scope: "global", dir: home }, { scope: "builtin", dir: BUILTIN_DIR });
  // Built-in packs (templates/packs/<pack>/{roles,teams,processes}), then the agents.
  if (existsSync(PACKS_DIR)) for (const pack of readdirSync(PACKS_DIR).sort()) if (ID.test(pack)) scopes.push({ scope: "builtin", dir: join(PACKS_DIR, pack) });
  scopes.push({ scope: "builtin", dir: PLUGIN_ROOT, rolesDir: AGENTS_DIR, rolesOnly: true });
  return scopes;
}

// Throws when dir exists but can't be listed (a plain file named roles, say): the
// caller records that and fails closed, never open.
function files(dir: string, ext: string): { id: string; path: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(ext)).sort().map((f) => ({ id: f.slice(0, -ext.length), path: join(dir, f) }));
}

// Every role id counts as broken when a scope's roles folder can't be listed.
export const ANY_ROLE = "*";

export function loadOrg(cwd: string, config: Table, home = defaultHome()): Org {
  const org: Org = { roles: new Map(), teams: new Map(), processes: new Map(), problems: [], brokenRoles: new Set() };
  for (const { scope, dir, rolesDir, rolesOnly } of orgScopes(cwd, config, home)) {
    const read = <T>(sub: string, ext: string, parse: (text: string, id: string) => T, each: (id: string, path: string, value: T) => void) => {
      if (rolesOnly && sub !== "roles") return;
      const where = sub === "roles" && rolesDir ? rolesDir : join(dir, sub);
      let found: { id: string; path: string }[];
      try {
        found = files(where, ext);
      } catch (e) {
        org.problems.push(`${where}: can't be listed: ${(e as Error).message}`);
        if (sub === "roles") org.brokenRoles.add(ANY_ROLE);
        return;
      }
      for (const f of found) {
        if (!ID.test(f.id)) {
          org.problems.push(`${f.path}: file name must match ${ID.source}`);
          continue;
        }
        try {
          // T6: a regular file only (a symlink to a device reports size 0 and never
          // ends), and check the size before reading so a huge file never lands in memory.
          // Stat and read the same open handle, so the file can't be swapped in between.
          // O_NONBLOCK: opening a FIFO doesn't wait for a writer (no FIFOs on Windows).
          const fd = openSync(f.path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
          let text: string;
          try {
            const st = fstatSync(fd);
            if (!st.isFile()) throw new Error("not a regular file");
            if (st.size > MAX_BYTES) throw new Error("file is over 64 KB");
            text = readFileSync(fd, "utf8");
          } finally {
            closeSync(fd);
          }
          each(f.id, f.path, parse(text, f.id));
        } catch (e) {
          org.problems.push(`${f.path}: ${(e as Error).message}`);
          if (sub === "roles") org.brokenRoles.add(f.id);
        }
      }
    };
    read("roles", ".md", parseRole, (id, path, role) => {
      const chain = org.roles.get(id);
      if (chain) chain.files.push({ scope, path, role });
      else org.roles.set(id, { id, role, files: [{ scope, path, role }] });
    });
    read("teams", ".toml", parseTeam, (id, path, value) => {
      if (!org.teams.has(id)) org.teams.set(id, { scope, path, value });
    });
    read("processes", ".toml", parseProcess, (id, path, value) => {
      if (!org.processes.has(id)) org.processes.set(id, { scope, path, value });
    });
  }
  return org;
}

export const loadRoles = (cwd: string, config: Table, home = defaultHome()): Map<string, RoleChain> => loadOrg(cwd, config, home).roles;

export function loadProcesses(cwd: string, config: Table, home = defaultHome()): Map<string, Found<Process> & { process: Process }> {
  const out = new Map<string, Found<Process> & { process: Process }>();
  for (const [id, f] of loadOrg(cwd, config, home).processes) out.set(id, { ...f, process: f.value });
  return out;
}
