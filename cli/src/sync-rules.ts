// saw sync: Claude Code settings that follow from saw's config (plan 00 steps 7 and 8).
// Only what saw wrote is changed or taken back out; a track file records it, so a
// value the user set by hand stays theirs.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { branchTypes } from "./branch";
import type { Table } from "./defaults";
import { readIfExists } from "./fs";

const CAP_ENV = "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP";

function readJson(path: string): Record<string, unknown> | undefined {
  const raw = readIfExists(path);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`${path} is not valid JSON; fix it before saw sync`);
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function readTrack(track: string): Record<string, unknown> {
  try {
    return readJson(track) ?? {};
  } catch {
    return {}; // a broken track file: nothing written by saw
  }
}

// verify.stop_block_cap -> env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP in `path` (0 = take saw's value out).
export function syncStopCap(path: string, track: string, config: Table, dryRun = false): { cap?: string; kept?: string; changed: boolean } {
  const n = Number(((config.verify ?? {}) as { stop_block_cap?: number }).stop_block_cap ?? 0);
  const want = Number.isInteger(n) && n > 0 ? String(n) : undefined;
  const settings = readJson(path) ?? {};
  const env = { ...((settings.env ?? {}) as Record<string, string>) };
  const ours = readTrack(track)[CAP_ENV] as string | undefined;
  const current = env[CAP_ENV];
  // Set by the user (not what saw last wrote): leave it.
  if (current !== undefined && current !== ours) return { kept: current, changed: false };
  if (current === want) return { cap: want, changed: false };
  if (dryRun) return { cap: want, changed: true };
  if (want) env[CAP_ENV] = want;
  else delete env[CAP_ENV];
  const next = { ...settings, env };
  if (!Object.keys(env).length) delete (next as Record<string, unknown>).env;
  writeJson(path, next);
  if (want) writeJson(track, { [CAP_ENV]: want });
  else rmSync(track, { force: true });
  return { cap: want, changed: true };
}

type Rules = { allow: string[]; ask: string[]; deny: string[] };
export const OVERRIDE_RULES = ["saw task waive", "saw task reopen", "saw task adopt", "saw task stop-reviews", "saw context continue", "saw adr unlock"].map((c) => `Bash(${c}:*)`);
const LISTS = ["allow", "ask", "deny"] as const;

// Claude Code permission rules that match autonomy.actions. "allow" runs without a prompt
// (saw guard still keeps the base branch and force out); merge, force-push and publish are
// denied, which beats every permission mode.
export function permissionRules(config: Table): Rules {
  const actions = (((config.autonomy ?? {}) as { actions?: Record<string, string> }).actions ?? {});
  const safety = (config.safety ?? {}) as { push?: string };
  const push = safety.push === "never" || actions.push === "never" ? "never" : safety.push === "ask" || actions.push === "ask" ? "ask" : actions.push;
  const rules: Rules = { allow: [], ask: [], deny: [] };
  if (actions.commit === "allow") rules.allow.push("Bash(git commit:*)");
  if (push === "allow") rules.allow.push("Bash(git push:*)");
  if (actions.open_pr === "ask" && (actions.commit === "allow" || push === "allow")) rules.ask.push("Bash(gh pr create:*)");
  // Only when saw lets work leave the machine on its own: then these are the hard stops.
  if (rules.allow.length) rules.deny.push("Bash(git push --force:*)", "Bash(git push -f:*)", "Bash(git push --force-with-lease:*)", "Bash(gh pr merge:*)", "Bash(npm publish:*)", "Bash(bun publish:*)");
  // Plan 15 Part G: the owner's overrides always ask, and no rule here ever allows one.
  rules.ask.push(...OVERRIDE_RULES);
  return rules;
}

// permissionRules -> permissions.allow|ask|deny in `path`. Rules saw added before and no
// longer wants are taken out; rules the user wrote are never touched.
export function syncPermissionRules(path: string, track: string, config: Table, dryRun = false): { added: string[]; removed: string[]; changed: boolean } {
  const want = permissionRules(config);
  const settings = readJson(path) ?? {};
  const perms = { ...((settings.permissions ?? {}) as Partial<Rules> & Record<string, unknown>) };
  const ours = readTrack(track) as Partial<Rules>;
  const added: string[] = [];
  const removed: string[] = [];
  const nowOurs: Rules = { allow: [], ask: [], deny: [] };
  for (const list of LISTS) {
    const have = Array.isArray(perms[list]) ? (perms[list] as string[]) : [];
    const mine = ours[list] ?? [];
    const drop = mine.filter((r) => !want[list].includes(r) && have.includes(r));
    const add = want[list].filter((r) => !have.includes(r));
    removed.push(...drop);
    added.push(...add);
    // A rule the user already had stays theirs: not added by saw, so never removed.
    nowOurs[list] = [...mine.filter((r) => want[list].includes(r) && have.includes(r)), ...add];
    const next = [...have.filter((r) => !drop.includes(r)), ...add];
    if (next.length) perms[list] = next;
    else delete perms[list];
  }
  const changed = added.length > 0 || removed.length > 0;
  if (dryRun || !changed) return { added, removed, changed };
  const out = { ...settings, permissions: perms };
  if (!Object.keys(perms).length) delete (out as Record<string, unknown>).permissions;
  writeJson(path, out);
  if (LISTS.some((l) => nowOurs[l].length)) writeJson(track, nowOurs);
  else rmSync(track, { force: true });
  return { added, removed, changed };
}

const TYPES_LINE = /<!-- saw:branch-types -->[^\n]*?<!-- \/saw:branch-types -->/;

// D40: the branch.types line in the installed global fragment (~/.claude/saw-workflow.md),
// between its markers, so every session names branches the way the guard enforces them.
// A fragment without the markers, or no fragment, is left alone.
export function syncBranchTypes(fragment: string, config: Table, dryRun = false): { changed: boolean } {
  const text = readIfExists(fragment);
  if (text === undefined || !TYPES_LINE.test(text)) return { changed: false };
  const list = branchTypes(config);
  const line = `<!-- saw:branch-types -->Branch names: \`<type>/<kebab-description>\`, types: ${list.join(", ")}.<!-- /saw:branch-types -->`;
  const next = text.replace(TYPES_LINE, line);
  if (next === text) return { changed: false };
  if (!dryRun) writeFileSync(fragment, next);
  return { changed: true };
}
