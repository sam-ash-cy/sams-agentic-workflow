// Core's side of the org seam (ADR 0005). saw core never imports the org module
// (packages/org); when org.enabled is on it runs the org's CLI as a separate process
// and talks JSON over stdin/stdout. With the org off, nothing here loads org code.
// This file imports nothing from core so config.ts can take ID from it without a cycle.

import { join } from "node:path";

type Table = Record<string, unknown>;
type Verdict = { decision: "deny" | "ask"; reason: string } | undefined;

// Plain names for roles, teams, processes and businesses, never paths (T4 in
// docs/plans/v2/01-org-kernel.md). The org module checks its ids against the same rule.
export const ID = /^[a-z][a-z0-9-]{0,63}$/;

// The org's entry point. Same repo and release as core, so core finds it relative to itself.
export const ORG_CLI = join(import.meta.dir, "..", "..", "packages", "org", "src", "cli.ts");

export const orgEnabled = (config: Table): boolean => ((config.org ?? {}) as { enabled?: unknown }).enabled === true;

// Core's help text for the org: enable/disable are core's, the rest are forwarded.
export const ORG_USAGE = `  org enable | disable [--scope ...]   turn the opt-in org module (roles, teams, processes) on or off; default scope: project
  role list | show <id> | new <id>   (org) roles from the project, business, ~/.saw and built-in scopes
  team list | show <id>              (org) teams/<id>.toml: members, lead, process
  process show <id>                  (org) processes/<id>.toml: stages, gates and transitions
  org lint                           (org) check every role, team and process file, and each process graph
  org standup                        (org) done, in progress, blocked and waiting on you`;

// Commands that belong to the org module: core forwards them, or says the org is off.
export const isOrgCommand = (command: string | undefined, sub?: string): boolean => ["role", "team", "process", ...RAW_ARGV].includes(command ?? "") || (command === "org" && ["lint", "standup", ...DISPATCH].includes(sub ?? ""));
// The bus and board (plan 02) and the dispatcher (plan 03) parse their own flags: they get argv as typed.
export const RAW_ARGV = ["board", "msg", "bus"];
export const DISPATCH = ["tick", "run", "stop", "status"];
export const rawOrgArgv = (command: string | undefined, sub?: string): boolean => RAW_ARGV.includes(command ?? "") || (command === "org" && DISPATCH.includes(sub ?? ""));

const RANK = ["never", "ask", "propose", "allow"];

// The stricter of two autonomy levels; auto counts as allow. Core applies this to what
// the org returns, so a buggy or hostile org can only narrow the layer config (T1).
export function stricterLevel(layer: string, other: unknown): string {
  if (typeof other !== "string") return layer;
  const l = RANK.indexOf(layer);
  if (l < 0) return layer;
  const o = RANK.indexOf(other === "auto" ? "allow" : other);
  if (o < 0) return "never";
  return RANK[Math.min(l, o)]!;
}

function tighten(config: Table, actions: unknown): Table {
  if (!actions || typeof actions !== "object") return config;
  const out = structuredClone(config);
  const layer = ((out.autonomy ?? {}) as { actions?: Record<string, string> }).actions ?? {};
  for (const action of Object.keys(layer)) layer[action] = stricterLevel(layer[action]!, (actions as Record<string, unknown>)[action]);
  return out;
}

const CHANGING_TOOLS = ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "Agent", "Task"];

export interface Identity {
  config: Table;
  role?: string;
  verdict?: Verdict;
}

// Identity for the guard (plan 01). With SAW_ROLE unset this is a no-op and the guard
// is v1's. With it set, the org module resolves the role in its own process; core keeps
// only the tightening. Anything that changes something fails closed when the org is
// off, the spawn fails or the answer is malformed: a dropped role would leave the
// looser layer config in force.
export function identity(
  config: Table,
  input: { tool_name?: string; tool_input?: unknown },
  cwd: string,
  env: Record<string, string | undefined> = process.env,
  home?: string,
): Identity {
  const role = env.SAW_ROLE;
  if (!role) return { config };
  // Reads are never narrowed by a role, so they don't pay for a spawn.
  if (!CHANGING_TOOLS.includes(input.tool_name ?? "")) return { config, role };
  const deny = (reason: string): Identity => ({ config, role, verdict: { decision: "deny", reason } });
  if (!orgEnabled(config)) return deny(`role "${role}" (SAW_ROLE) needs the org module, which is off; run saw org enable`);
  const p = Bun.spawnSync([process.execPath, "--no-install", ORG_CLI, "identity"], {
    cwd,
    stdin: Buffer.from(JSON.stringify({ config, input, cwd, home, role })),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  if (p.exitCode !== 0) return deny(`role "${role}" (SAW_ROLE): the org module failed: ${p.stderr.toString().trim().split("\n")[0] || `exit ${p.exitCode}`}`);
  let answer: { actions?: unknown; verdict?: unknown };
  try {
    answer = JSON.parse(p.stdout.toString());
  } catch {
    return deny(`role "${role}" (SAW_ROLE): the org module's answer isn't JSON`);
  }
  const v = answer.verdict as { decision?: unknown; reason?: unknown } | undefined | null;
  if (v != null && !((v.decision === "deny" || v.decision === "ask") && typeof v.reason === "string")) return deny(`role "${role}" (SAW_ROLE): the org module's verdict is malformed`);
  return { config: tighten(config, answer.actions), role, verdict: v ? { decision: v.decision as "deny" | "ask", reason: v.reason as string } : undefined };
}

// saw role|team|process|org lint: run by the org module with the resolved config on
// stdin; its output goes straight to the terminal.
export function forwardOrg(argv: string[], cwd: string, config: Table): number {
  if (!orgEnabled(config)) {
    console.error(`saw: ${argv.slice(0, 2).join(" ")} is part of the org module, which is off; run saw org enable`);
    return 1;
  }
  const p = Bun.spawnSync([process.execPath, "--no-install", ORG_CLI, ...argv], {
    cwd,
    stdin: Buffer.from(JSON.stringify({ config, cwd })),
    stdout: "inherit",
    stderr: "inherit",
  });
  return p.exitCode ?? 1;
}
