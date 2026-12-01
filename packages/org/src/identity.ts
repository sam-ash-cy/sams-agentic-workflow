// Identity in guard (plan 01). Runners set SAW_ROLE (and SAW_ITEM); guard resolves the
// role and runs on effective = strictest(layer, every scope's role file) per action.
// A role can never exceed the layer config (T1, T2). With SAW_ROLE unset, nothing here
// runs and the guard is v1's.

import { isAbsolute, relative, resolve as resolvePath } from "node:path";
import type { Table } from "../../../cli/src/core-api";
import { writeShaped } from "../../../cli/src/core-api";
import { LEVELS } from "./role";
import { ANY_ROLE, loadOrg, type RoleChain } from "./scope";

export const ROLE_LEVELS = LEVELS;
const RANK = ["never", "ask", "propose", "allow"];

type Verdict = { decision: "deny" | "ask"; reason: string } | undefined;

// The stricter of the layer's level and the role's grant. auto is allow. An unknown
// layer value is left alone (the guard treats it as v1 does).
export function intersectLevel(layer: string, role: string | undefined): string {
  if (role === undefined) return layer;
  const r = RANK.indexOf(role === "auto" ? "allow" : role);
  const l = RANK.indexOf(layer);
  if (l < 0) return layer;
  if (r < 0) return "never";
  return RANK[Math.min(l, r)]!;
}

export function effectiveConfig(config: Table, chain: RoleChain): Table {
  const out = structuredClone(config) as Table;
  const autonomy = (out.autonomy ?? {}) as { actions?: Record<string, string> };
  const actions = autonomy.actions ?? {};
  for (const action of Object.keys(actions)) {
    for (const f of chain.files) actions[action] = intersectLevel(actions[action]!, f.role.autonomy?.[action]);
  }
  return out;
}

// A glob that could reach outside the project is dropped (T3): absolute, home, drive
// or any ".." segment.
export function escapes(glob: string): boolean {
  return /^([\\/]|~|[a-zA-Z]:)/.test(glob) || glob.split(/[\\/]/).includes("..");
}

// Whether every scope's paths.write (where one sets it) allows this file. A role
// no scope restricts writes for answers true: the v1 rules decide.
function writeAllowed(chain: RoleChain, file: string, cwd: string): boolean {
  const rel = relative(resolvePath(cwd), resolvePath(cwd, file));
  const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  for (const f of chain.files) {
    const globs = f.role.paths?.write;
    if (!globs) continue;
    const safe = globs.filter((g) => !escapes(g));
    if (!inside || !safe.some((g) => new Bun.Glob(g).match(rel.replace(/\\/g, "/")))) return false;
  }
  return true;
}

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const CHANGING_TOOLS = ["Bash", ...EDIT_TOOLS, "Agent", "Task"];

export interface Identity {
  config: Table;
  role?: string;
  verdict?: Verdict;
}

export function identity(
  config: Table,
  input: { tool_name?: string; tool_input?: { command?: unknown; file_path?: unknown; notebook_path?: unknown } },
  cwd: string,
  env: Record<string, string | undefined> = process.env,
  home?: string,
): Identity {
  const id = env.SAW_ROLE;
  if (!id) return { config };
  const tool = input.tool_name ?? "";
  const org = home === undefined ? loadOrg(cwd, config) : loadOrg(cwd, config, home);
  const chain = org.roles.get(id);
  // A role file that fails to parse in any scope fails closed too: without it, only
  // the other (possibly looser) scopes' grants would apply.
  if (org.brokenRoles.has(id) || org.brokenRoles.has(ANY_ROLE)) {
    return { config, role: id, verdict: CHANGING_TOOLS.includes(tool) ? { decision: "deny", reason: `role "${id}" (SAW_ROLE) has a file that can't be read; run saw org lint` } : undefined };
  }
  // T5: an unknown role fails closed for anything that changes something.
  if (!chain) {
    return { config, role: id, verdict: CHANGING_TOOLS.includes(tool) ? { decision: "deny", reason: `role "${id}" (SAW_ROLE) isn't defined in any scope; run saw role list` } : undefined };
  }
  const effective = effectiveConfig(config, chain);
  const t = input.tool_input;
  if (EDIT_TOOLS.includes(tool)) {
    const file = typeof t?.file_path === "string" ? t.file_path : typeof t?.notebook_path === "string" ? t.notebook_path : undefined;
    if (file && !writeAllowed(chain, file, cwd)) return { config: effective, role: id, verdict: { decision: "deny", reason: `role "${id}": ${file} is outside its paths.write` } };
  }
  if (tool === "Bash" && typeof t?.command === "string" && writeShaped(t.command) && chain.files.some((f) => f.role.paths?.write)) {
    return { config: effective, role: id, verdict: { decision: "ask", reason: `role "${id}" limits paths.write, and a shell write can't be checked against it` } };
  }
  return { config: effective, role: id };
}
