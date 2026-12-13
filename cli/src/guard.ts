// `saw guard`: a PreToolUse hook that enforces [safety] and [autonomy]
// mechanically, instead of relying on instructions. "never" denies, "ask"
// hands the decision to the user, anything else allows.

import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { attributionGuard, autoActionGuard, branchNameGuard, branchSettings, currentBranch, onBase, worktreeTask } from "./branch";
import type { Table } from "./defaults";
import { checksSince, currentTask, prePrSkills, withGitMemo } from "./task";
import { guardAgent, implementerEdit } from "./model-guard";
import { testsFirstEdit } from "./tests-first";
import { routingBash, routingEdit } from "./routing-guard";
import { trailGuard } from "./trail";
import { capQuestion, capReached, reviewerCheck, reviewerGuard, signedMode } from "./signed-review";
import { verifyBlock } from "./verify-guard";
import { commandTarget } from "./command-target";
import { REVIEW_KEY } from "./signing-key";
import { identity } from "./org-gate";
import { carriesOverride, clearApproval, forwardsInput, overrideDecision } from "./owner-approval";
import { adrLockGuard, adrShellGuard } from "./adr-lock";
import { holdGuard } from "./context-hold";
import { hardcodedSecret, restorePlaceholders } from "./redact";
import { isRmRfEntry, rmGuard } from "./rm-guard";
import { mergedPrGuard } from "./merged-pr";
import { protectedBranchGuard } from "./protected-branch";
import { once } from "./hooks/once";

type Decision = "deny" | "ask";
type Verdict = { decision: Decision; reason: string } | undefined;

const SPAWN = /\bclaude\s+(-p|--print)\b/;
const WORKTREE = /\bgit\s+worktree\s+add\b/;
// saw org tick|run starts claude -p sessions and worktrees through its runners (plan 03 H1).
const ORG_DISPATCH = /\b(saw|main\.ts)\b[^;|&\n]*\borg\s+(tick|run)\b/;

// Shell commands that count as each autonomy action.
const ACTIONS: Record<string, RegExp> = {
  push: /\bgit\s+push\b/,
  commit: /\bgit\s+commit\b/,
  open_pr: /\bgh\s+pr\s+create\b/,
  add_dependency: /\b(bun|npm|pnpm|yarn)\s+(add|install|i)\s+\S|\bcomposer\s+require\b|\bpip\s+install\s+\S|\bcargo\s+add\b/,
  // A new headless Claude session.
  spawn_sessions: SPAWN,
  // The dispatcher's runners: at the spawn_sessions level.
  spawn_org: ORG_DISPATCH,
  // The bus (plan 02): pushing the saw-org branch, and posting to the github mirror.
  bus_push: /\b(saw|main\.ts)\s+bus\s+sync\b[^;|&\n]*\s--push\b/,
  bus_post: /\b(saw|main\.ts)\s+bus\s+sync\b[^;|&\n]*\s--post\b/,
};

// verify.mode hard holds these until the open task is Verified (verify-guard.ts).
const VERIFIED_ONLY = ["commit", "push", "open_pr"];

// safety.destructive_approval / deploy_approval: always ask, whatever the autonomy level.
const DESTRUCTIVE = /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s)|\bgit\s+branch\s+-D\b|\b(drop|truncate)\s+(table|database)\b|\bmigrate:fresh\b|\bdb:wipe\b/i;
const DEPLOY = /\b(terraform|tofu)\s+(apply|destroy)\b|\bkubectl\s+(apply|delete)\b|\bhelm\s+(install|upgrade|uninstall)\b|\b(fly|flyctl)\s+deploy\b|\bvercel\b.*--prod\b|\bgh\s+release\s+create\b|\bnpm\s+publish\b|\bbun\s+publish\b|\bsaw\s+repo\s+apply\b|main\.ts\s+repo\s+apply\b/;
// safety.no_secrets: any command naming a .env file (quoted or not; read, copy,
// grep or source alike). Example and template variants are fine.
const SECRETS = /(^|[\s'"=:<\\/])\.env(\.(?!(example|sample|template|dist)\b)[\w.-]+)?(?=['"\s;|&>)]|$)/;

const EXISTS_ONLY = /^(ls|test|\[)( [^;|&<>`$]*)?$/;

// The agent editing its own guardrails: saw config set|unset of a guard key,
// or a shell write to a settings layer. Always the user's call.
const CONFIG_EDIT = /\b(saw|main\.ts)\s+config\s+(set|unset)\s+(\S+\s+)*["']?((safety|autonomy|features|routing\.mode|branch\.protected|pr\.required|pr\.after_merge)\b|verify\.)/;
// saw bus sync reads the --set override layer for its publish level, so a sync that
// overrides a guard key (safety/autonomy/features/bus) would push or post without asking.
// saw org tick|run reads it too, for its runners and org caps (plan 03 H1).
const BUS_SYNC = /\b(saw|main\.ts)\b.*\bbus\s+sync\b/;
const GUARD_SET = /--set[\s=]+["']?(safety|autonomy|features|bus)\./;
const ORG_GUARD_SET = /--set[\s=]+["']?(safety|autonomy|features|bus|runners|org|board|branch)\./;
const setsGuardKey = (s: string): boolean =>
  s.split(/[;|&\n]/).some((part) => (BUS_SYNC.test(part) && GUARD_SET.test(part)) || (ORG_DISPATCH.test(part) && ORG_GUARD_SET.test(part)));
// The bus signs as SAW_ROLE (or solo inside Claude Code): a saw bus command on a line that
// sets, unsets or clears either variable (inline, env, env -u/-i, unset, $env:, Remove-Item
// Env:, [Environment]::SetEnvironmentVariable) would act as another role (S2, plan 03 H2).
const SAW_BUS_CMD = /\b(saw|main\.ts)\b[^;|&\n]*\b(board|msg|bus|org)\b/;
const IDENTITY_ENV = /\b(SAW_ROLE|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)\b|(^|[\s;|&(])env\s+(-\S+\s+)*(-[a-zA-Z]*[iu]\b|--(ignore-environment|unset)\b|-(\s|$))/;
const roleSpoof = (s: string): boolean => SAW_BUS_CMD.test(s) && IDENTITY_ENV.test(s);
// The agent driving the settings dashboard's write API would edit its own guardrails without
// asking. A command that sends a request to a loopback /api/ path, or sets the dashboard's
// csrf header, is out; the page itself is for the user's browser. Only that: grepping the
// source for the header name is fine. (The dashboard also needs a session cookie that only
// the printed launch address hands out, so this rule is the second wall, not the first.)
const DASHBOARD_API = /(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/(api\/|pane-session)|(-H|--header)\s*["']?x-saw-csrf|["']x-saw-csrf["']\s*[:,=]/i;
const SETTINGS_FILE =/(^|[\\/])workflow(\.local)?\.toml$/;
const SETTINGS_WRITE = /(>>?|\btee\b|\bsed\s+-i|\bSet-Content\b|\bAdd-Content\b|\bOut-File\b|\b(cp|mv|Copy-Item|Move-Item)\b)[^;|&]*\bworkflow(\.local)?\.toml\b/;

// Spellings folded to one form before matching, so neither the deny-list nor
// the action patterns can be sidestepped: git's global options (`git -C . push`)
// are dropped; rm's flags in any order ("-fr", "--recursive --force") become
// "rm -rf"; any download piped to a shell becomes "curl | sh"; a quoted single
// word loses its quotes (`"git" "push"` is git push).
const normalise = (s: string): string =>
  s.trim().replace(/\s+/g, " ")
    .replace(/"([^"\s$`\\]+)"|'([^'\s]+)'/g, (_, d?: string, q?: string) => d ?? q ?? "")
    .replace(/\bgit((?: (?:-C \S+|-c \S+|--git-dir(?:=| )\S+|--work-tree(?:=| )\S+|--namespace(?:=| )\S+|--no-pager|-P|--bare|--no-replace-objects|--literal-pathspecs|--no-optional-locks))+)(?= )/g, "git")
    .replace(/\brm((?: -{1,2}[a-zA-Z-]+)+)/g, (m, flags: string) => {
      const f = flags.replace(/--recursive/g, "-r").replace(/--force/g, "-f");
      return /-[a-zA-Z]*[rR]/.test(f) && /-[a-zA-Z]*f/.test(f) ? "rm -rf" : m;
    })
    .replace(/\b(curl|wget|iwr|Invoke-WebRequest)\b[^|;&]*\| ?(sudo )?(ba|z|da)?sh\b/g, "curl | sh");

// Quoted text that is only data (an echo, a commit message, a prompt) is
// blanked before the deny-list and action patterns run, so mentioning a
// command isn't running it. Only when every command on the line is one that
// treats its quoted arguments as text (DATA_ONLY); a line with anything else
// (a shell, sudo, awk, an interpreter...) is matched as written. A quote
// holding `$(` or a backtick, or holding no space, is never blanked.
// Matched against the line as written: git's global options (`-c core.editor=...`)
// and rg's --pre can run a string, so neither form counts as data-only.
// Read-only commands that never run their arguments (cd, ls, cat, tail...) can
// share the line without making the quoted text live.
const DATA_ONLY = /^(echo|printf|grep|claude|true|cd|ls|cat|head|tail|wc|sort|uniq|cut|git (commit|tag|log|notes)|gh (pr|issue) (create|comment|edit|close|review))\b/;
const QUOTED = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
// A heredoc with a quoted delimiter expands nothing, and fed to cat or tee its
// body is only written out, so it is data too (not when piped or chained on).
const DATA_HEREDOC = /^(\s*(?:cat|tee(?: -a)?)\b[^\n|;&`$]*<<-?\s*(['"])(\w+)\2[^\n|;&`$]*\n)[\s\S]*?\n\3[ \t]*$/gm;

export function blankQuotedData(cmd: string): string {
  cmd = cmd.replace(DATA_HEREDOC, (_, head: string, _q: string, tag: string) => `${head}${tag}`);
  const outside = cmd.replace(QUOTED, "Q");
  if (/[`$<>]\(|`|\$\(/.test(outside)) return cmd;
  const segments = outside.split(/\s*(?:\|\|?|&&?|;|\n)\s*/).filter((s) => s.trim());
  if (!segments.every((s) => DATA_ONLY.test(s.trim().replace(/\s+/g, " ")))) return cmd;
  return cmd.replace(QUOTED, (m, dq: string | undefined, sq: string | undefined) => {
    const body = dq ?? sq ?? "";
    if (!/\s/.test(body) || /\$\(|`/.test(body)) return m;
    return '""';
  });
}

// A settings file is this project's when it sits in the working directory, one
// of its ancestors (a parent layer) or below it. Anything else (another repo, a
// sandbox under the temp dir) isn't a layer the agent here runs under.
// On Windows a Git Bash drive path (/c/...) is read as the C: drive.
export function isProjectSettings(path: string, cwd = process.cwd()): boolean {
  // A variable or a home shortcut can't be resolved here, so it counts. A `~`
  // inside a path is a Windows short name (RUNNER~1), not home.
  if (/[$%`]|^~/.test(path)) return true;
  const win = process.platform === "win32";
  const fold = (s: string): string => win ? s.toLowerCase() : s;
  const dir = fold(resolvePath(cwd, win ? path.replace(/^\/([a-zA-Z])(?=\/)/, "$1:") : path, ".."));
  const here = fold(resolvePath(cwd));
  const inside = (a: string, b: string): boolean => {
    const rel = relative(a, b);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  return inside(dir, here) || inside(here, dir);
}

const SETTINGS_PATHS = /"([^"]*workflow(?:\.local)?\.toml)"|'([^']*workflow(?:\.local)?\.toml)'|([^\s"'<>|;&]*workflow(?:\.local)?\.toml)/g;

function writesProjectSettings(cmd: string, cwd: string): boolean {
  if (!SETTINGS_WRITE.test(cmd)) return false;
  // A copy or move can land a settings file here under a destination that names no file.
  if (/\b(cp|mv|Copy-Item|Move-Item|ln|rsync|install)\b/.test(cmd)) return true;
  const paths = [...cmd.matchAll(SETTINGS_PATHS)].map((m) => m[1] ?? m[2] ?? m[3]);
  return paths.length === 0 || paths.some((p) => isProjectSettings(p, cwd));
}

interface Safety {
  deny?: string[];
  push?: string;
  destructive_approval?: boolean;
  deploy_approval?: boolean;
  no_secrets?: boolean;
}

export function guardCommand(config: Table, command: string, cwd = process.cwd(), skipVerify = false, skipMerged = false): Verdict {
  const full = normalise(command);
  // Secrets and settings checks see the whole line: a quoted path is still a path.
  const cmd = normalise(blankQuotedData(command));
  const safety = (config.safety ?? {}) as Safety;
  for (const pattern of safety.deny ?? []) {
    // The rm -rf entry is judged by its target (safety.rm_rf, rm-guard.ts), not its spelling.
    if (!pattern || isRmRfEntry(normalise(pattern))) continue;
    if (cmd.includes(normalise(pattern))) return { decision: "deny", reason: `"${pattern}" is on the safety.deny list` };
  }
  // A delete inside text that can run (ssh host "...", xargs, eval) is read from the text.
  const at = cmd.indexOf("rm -rf");
  const removal = rmGuard(config, command, cwd) ?? (at >= 0 ? rmGuard(config, cmd.slice(at).replace(/["'][\s\S]*$/, ""), cwd) : undefined);
  if (removal?.decision === "deny") return removal;
  // Existence checks (ls, test -f, [ -f ]) read nothing; anything chained after them still counts.
  if (safety.no_secrets && SECRETS.test(full) && !EXISTS_ONLY.test(full)) return { decision: "deny", reason: "safety.no_secrets: don't read or copy secrets files in the session" };
  if (DASHBOARD_API.test(cmd)) return { decision: "deny", reason: "the settings dashboard's API is for your browser: ask the user to change the setting there, or use saw config set" };
  if (CONFIG_EDIT.test(full) || writesProjectSettings(full, cwd)) return { decision: "ask", reason: "changing workflow settings that guard the agent needs your approval" };
  if (roleSpoof(full)) return { decision: "ask", reason: "setting or clearing SAW_ROLE or CLAUDECODE for a saw board/msg/bus/org command acts as another role: needs your approval" };
  if (setsGuardKey(full)) return { decision: "ask", reason: "saw bus sync or saw org tick|run with --set of a guard, runner or org key needs your approval" };
  const features = (config.features ?? {}) as Record<string, boolean>;
  if (!features.parallel_sessions && ORG_DISPATCH.test(cmd)) return { decision: "deny", reason: "features.parallel_sessions is off: saw org tick|run starts sessions" };
  if (!features.parallel_sessions && SPAWN.test(cmd)) return { decision: "deny", reason: "features.parallel_sessions is off: no new sessions" };
  if (!features.worktrees && WORKTREE.test(cmd)) return { decision: "deny", reason: "features.worktrees is off" };
  const autonomy = (config.autonomy ?? {}) as { level?: string; actions?: Record<string, string> };
  const actions = autonomy.actions ?? {};
  const levels: Record<string, string | undefined> = { ...actions, push: strictest(safety.push, actions.push), bus_push: strictest(safety.push, actions.push), spawn_org: actions.spawn_sessions };
  // verify.mode hard: nothing leaves the machine (or lands in history) from an unverified task.
  if (!skipVerify && VERIFIED_ONLY.some((a) => ACTIONS[a]!.test(cmd))) {
    // Measure the repo the command acts on (git -C, cd), not the session's starting checkout.
    const block = verifyBlock(config, commandTarget(command, cwd));
    if (block?.decision === "deny") return block;
    // An ask (review cap reached) still goes through the autonomy, branch and force rules
    // below: any deny there wins, and the ask stands only if nothing denies.
    if (block) {
      const rest = guardCommand(config, command, cwd, true);
      return rest?.decision === "deny" ? rest : block;
    }
  }
  // [pre_pr] skills (folded from the pre-pr-gate mod): no PR until each is recorded.
  if (ACTIONS.open_pr!.test(cmd)) {
    const task = currentTask(commandTarget(command, cwd));
    if (task) {
      const results = checksSince(commandTarget(command, cwd), task.from);
      const missing = prePrSkills(config, task.tier).map((n) => `skill:${n}`).filter((n) => results.get(n)?.status !== "pass");
      if (missing.length) return { decision: "deny", reason: `[pre_pr] skills must run before the PR: ${missing.join(", ")}. Run each skill, then record it with saw task record <check> pass --note "..."; override: pre_pr.skills (~/.saw/config.toml or workflow.local.toml)` };
    }
  }
  // branch.protected: no commit, merge or push lands on the default or a release branch.
  const landing = protectedBranchGuard(config, cmd, commandTarget(command, cwd));
  if (landing) return landing;
  // pr.after_merge: no commit or push on a branch whose PR already merged or closed. An ask
  // still goes through the rules below, and any deny there wins.
  if (!skipMerged) {
    const merged = mergedPrGuard(config, cmd, commandTarget(command, cwd));
    if (merged?.decision === "deny") return merged;
    if (merged) {
      const rest = guardCommand(config, command, cwd, skipVerify, true);
      return rest?.decision === "deny" ? rest : merged;
    }
  }
  for (const [action, re] of Object.entries(ACTIONS)) {
    if (!re.test(cmd)) continue;
    // suggest: the agent only suggests, so it never takes these actions itself.
    const level = autonomy.level === "suggest" ? "never" : levels[action];
    if (level === "never") return { decision: "deny", reason: `autonomy: ${action} is ${autonomy.level === "suggest" ? "off under autonomy.level = suggest" : "set to never"}` };
    if (level === "ask") return { decision: "ask", reason: `autonomy: ${action} needs your approval` };
    if (level === "allow") {
      const target = autoActionGuard(config, action, cmd, cwd);
      if (target) return target;
    }
  }
  if (safety.destructive_approval && DESTRUCTIVE.test(cmd)) return { decision: "ask", reason: "safety.destructive_approval: destructive command" };
  if (safety.deploy_approval && DEPLOY.test(cmd)) return { decision: "ask", reason: "safety.deploy_approval: deploy or publish command" };
  return removal;
}

// Folders under ~/.claude that Claude Code itself tells the agent to write: the
// plan-mode plan file and the per-project auto memory. Blocking them breaks plan
// mode and memory, and they hold no settings, hooks or instructions. Fixed here,
// not a setting, so no settings layer can widen it.
const CLAUDE_CODE_OWNED = [/^plans[\\/][^\\/]+\.md$/, /^projects[\\/][^\\/]+[\\/]memory[\\/][^\\/]+\.md$/];

// autonomy.actions.edit_global: file edits under ~/.claude or ~/.saw, except
// CLAUDE_CODE_OWNED. Edits to a settings layer (workflow.toml,
// workflow.local.toml) always ask.
export function guardEdit(config: Table, path: string, home = homedir(), cwd = process.cwd()): Verdict {
  if (SETTINGS_FILE.test(path) && isProjectSettings(path, cwd)) return { decision: "ask", reason: `changing workflow settings needs your approval (${path})` };
  const level = ((config.autonomy ?? {}) as { actions?: Record<string, string> }).actions?.edit_global;
  if (level !== "never" && level !== "ask") return undefined;
  const full = resolvePath(path).toLowerCase();
  const global = [".claude", ".saw"].some((d) => {
    const rel = relative(resolvePath(home, d).toLowerCase(), full);
    if (rel.startsWith("..") || isAbsolute(rel)) return false;
    return !(d === ".claude" && CLAUDE_CODE_OWNED.some((re) => re.test(rel)));
  });
  if (!global) return undefined;
  return { decision: level === "never" ? "deny" : "ask", reason: `autonomy: edit_global is ${level === "never" ? "set to never" : "ask"} (${path})` };
}

// The file an edit tool touches (NotebookEdit names it notebook_path).
const editTarget = (t?: { file_path?: unknown; notebook_path?: unknown }): string | undefined =>
  typeof t?.file_path === "string" ? t.file_path : typeof t?.notebook_path === "string" ? t.notebook_path : undefined;

const strictestVerdict = (a: Verdict, b: Verdict): Verdict => a?.decision === "deny" ? a : b?.decision === "deny" ? b : a ?? b;

function strictest(a?: string, b?: string): string | undefined {
  for (const level of ["never", "ask"]) if (a === level || b === level) return level;
  return a ?? b;
}

// output.rewrite_commands: a Bash call that is exactly a [checks] command runs
// as `saw run <check>` instead, so its output is quiet and the result recorded.
export function rewriteCommand(config: Table, command: string): string | undefined {
  if (!((config.output ?? {}) as { rewrite_commands?: boolean }).rewrite_commands) return undefined;
  const cmd = normalise(command);
  const check = Object.entries((config.checks ?? {}) as Record<string, unknown>).find(([, c]) => typeof c === "string" && c.trim() && normalise(c) === cmd)?.[0];
  if (!check) return undefined;
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  return `${root ? `"${root}/bin/saw"` : "saw"} run ${check}`;
}

// The saw home (~/.saw, or $SAW_HOME) holds the signing key that signs saw's review
// records and the owner's approvals: an agent holding it could sign a review that never
// ran. Only the saw home counts, by any spelling; the project's own .saw folder
// (.saw/logs/*.log) and the key's bare name in a search, a message or a file name don't.
// - a path field (Read, Grep, Glob, Edit...) naming the key, a wildcard under the saw
//   home, or the saw home itself: denied;
// - a shell command with a path token under the saw home naming the key or a wildcard:
//   denied; any other mention (cd into it, list it, read a file there): a native ask.
// The hooks read the key in-process (signing-key.ts), never through a tool call, so this
// check never sees them.
type Access = "deny" | "ask" | undefined;
const KEY_NAME = new RegExp(`^${REVIEW_KEY}$`);
const GLOB = /[*?[]/;
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SLASH = String.raw`[\\/]+`;
const WIN = process.platform === "win32";
const fold = (s: string): string => (WIN ? s.toLowerCase() : s);

// An absolute path as a regex source, either slash direction, plus its Git Bash spelling (/c/...).
function absSpellings(p: string): string[] {
  const parts = p.split(/[\\/]+/).filter(Boolean).map(esc);
  const drive = /^([A-Za-z]):$/.exec(p.split(/[\\/]/)[0] ?? "")?.[1];
  const out = [(p.startsWith("/") ? SLASH : "") + parts.join(SLASH)];
  if (drive) out.push(SLASH + drive + SLASH + parts.slice(1).join(SLASH));
  return out;
}

const HOME_VARS = ["~", String.raw`\$HOME`, String.raw`\$\{HOME\}`, "%USERPROFILE%", "%HOMEDRIVE%%HOMEPATH%", String.raw`\$env:USERPROFILE`, String.raw`\$env:HOME`, String.raw`\$\{env:USERPROFILE\}`, String.raw`\$\{env:HOME\}`];
const SAW_HOME_VARS = [String.raw`\$SAW_HOME`, String.raw`\$\{SAW_HOME\}`, "%SAW_HOME%", String.raw`\$env:SAW_HOME`, String.raw`\$\{env:SAW_HOME\}`];

// Each spelling of the saw home, as the start of a path token.
function sawHomeRe(env: Record<string, string | undefined>, home: string): RegExp {
  const homes = [...HOME_VARS, ...absSpellings(home)].map((h) => `${h}${SLASH}\\.saw`);
  const saws = [...SAW_HOME_VARS, ...(env.SAW_HOME ? absSpellings(env.SAW_HOME) : [])];
  return new RegExp(`(?<![\\w.~$%-])(?:${[...homes, ...saws].join("|")})(?=$|[\\\\/\\s'"\`;|&)<>])((?:${SLASH}[^\\s'"\`;|&)<>]*)?)`, WIN ? "gi" : "g");
}

// A glob component that could match the key (review-*, r*, *key), not a bare * or **.
const globHitsKey = (c: string): boolean =>
  GLOB.test(c) && !/^\*+$/.test(c) && new RegExp(`^${c.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".")}$`).test(REVIEW_KEY);

// A path that names the key: a component that is the key, or a glob that could match it.
const namesKey = (p: string): boolean => p.split(/[\\/]+/).some((c) => KEY_NAME.test(c) || /^review-key[*?[]/.test(c) || globHitsKey(c));

// Where a path field points: inside the saw home, the saw home itself, or neither.
function sawHomePlace(value: string, cwd: string, env: Record<string, string | undefined>, home: string): "home" | "inside" | undefined {
  const dirs = [env.SAW_HOME, join(home, ".saw")].filter((d): d is string => !!d).map((d) => fold(resolvePath(d)));
  // A PowerShell path (.saw\key) is a path on macOS and Linux too.
  const v = expandHome(value, env, home).replace(/\\/g, "/");
  const full = fold(resolvePath(cwd, v.replace(/[*?[].*$/, "")));
  for (const d of dirs) {
    const rel = relative(d, full);
    if (rel === "") return "home";
    if (!rel.startsWith("..") && !isAbsolute(rel)) return "inside";
  }
  return undefined;
}

// Only fields that name what a tool touches: paths, globs and shell commands. Prompts,
// descriptions, messages, file contents and Grep's regex only mention text (the
// subagent a prompt starts is guarded on its own tool calls).
const PATH_FIELDS = ["file_path", "path", "notebook_path", "glob"];

export function sawHomeAccess(toolInput: unknown, toolName?: string, cwd = process.cwd(), env: Record<string, string | undefined> = process.env, home = homedir()): Access {
  if (typeof toolInput !== "object" || !toolInput) return undefined;
  const input = toolInput as Record<string, unknown>;
  // Glob's pattern is a path glob; Grep's is a regex over file contents.
  const fields = toolName === "Grep" ? PATH_FIELDS : [...PATH_FIELDS, "pattern"];
  for (const f of fields) {
    const v = input[f];
    if (typeof v !== "string" || !v) continue;
    if (namesKey(v)) return "deny";
    const place = sawHomePlace(v, cwd, env, home);
    if (place === "home" || (place === "inside" && GLOB.test(v))) return "deny";
  }
  if (typeof input.command !== "string") return undefined;
  const cmd = blankQuotedData(input.command);
  let found: Access;
  for (const m of cmd.matchAll(sawHomeRe(env, home))) {
    if (namesKey(m[1] ?? "") || GLOB.test(m[1] ?? "")) return "deny";
    found = "ask";
  }
  const tokens = cmd.split(/[\s'";|&()<>]+/).filter(Boolean);
  // Already inside the saw home (a cd that stuck): the key's bare name is its path.
  if (sawHomePlace(".", cwd, env, home) && tokens.some(namesKey)) return "deny";
  // A cd inside the command (cd ~ && cat .saw/<key>): judge relative paths from each
  // folder it moves to, not only from the hook's cwd.
  for (const m of cmd.matchAll(CD_RE)) {
    const dir = resolvePath(cwd, expandHome(m[1]!, env, home));
    if (sawHomePlace(".", dir, env, home) && tokens.some(namesKey)) return "deny";
    for (const t of tokens) {
      const place = sawHomePlace(t, dir, env, home);
      if (!place) continue;
      if (namesKey(t) || GLOB.test(t)) return "deny";
      found = "ask";
    }
  }
  // Inline code (bun -e, node -e, python -c, sh -c, eval ...) builds its own paths
  // (homedir() + '/.saw/...'), so there the key's bare name is enough.
  if (INLINE_CODE.test(cmd) && KEY_TEXT.test(cmd)) return "deny";
  return found;
}

const CD_RE = /(?:^|[;&|(]\s*)\s*(?:cd|pushd|chdir|Set-Location|sl|Push-Location)\s+(?:-\S+\s+)*([^\s;&|()<>]+)/gi;
const INLINE_CODE = /(?:^|[\s;&|(])(?:(?:bun|node|deno|python3?|py|perl|ruby|php|pwsh|powershell|osascript)(?:\.exe)?\s+(?:\S+\s+)*?(?:-e|--eval|-p|--print|-c|-Command|-EncodedCommand|-r|-x)\b|(?:sh|bash|zsh|dash|cmd)(?:\.exe)?\s+(?:-\S*\s+)*[-/][ck]\b|eval\b|Invoke-Expression\b|iex\b)/i;
const KEY_TEXT = new RegExp(REVIEW_KEY, "i");

// A path with a leading home or saw-home spelling replaced by the real folder.
function expandHome(value: string, env: Record<string, string | undefined>, home: string): string {
  let v = value.replace(new RegExp(`^(?:${HOME_VARS.join("|")})(?=$|[\\\\/])`, WIN ? "i" : ""), home);
  if (env.SAW_HOME) v = v.replace(new RegExp(`^(?:${SAW_HOME_VARS.join("|")})(?=$|[\\\\/])`, WIN ? "i" : ""), env.SAW_HOME);
  if (WIN) v = v.replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:");
  return v;
}

// Kept for callers that only need a yes or no.
export const reviewKeyAccess = (toolInput: unknown, toolName?: string): boolean => sawHomeAccess(toolInput, toolName) === "deny";

// The owner's pending approval and the redaction vault (real secrets) are saw's own: no tool reads or writes them.
// The guards' own state (the PR cache, running-check markers, the Stop and hook repeat
// records) decides what they let through, so an agent may not forge it.
const PRIVATE_ACCESS = [/override-approval\.json/, /branch-allow\.json/, /[\\/]redact[\\/][^\\/\s"']*\.json/, /(?:pr-state|stop-block|hook-seen)\.json/, /(?:^|[\\/\s"'`=(])running[\\/]/];
export function privateAccess(toolInput: unknown, toolName?: string): boolean {
  if (typeof toolInput !== "object" || !toolInput) return false;
  const input = toolInput as Record<string, unknown>;
  const fields = toolName === "Grep" ? [...PATH_FIELDS, "command"] : [...PATH_FIELDS, "command", "pattern"];
  const text = fields.map((f) => input[f]).filter((v): v is string => typeof v === "string").join("\n");
  return PRIVATE_ACCESS.some((re) => re.test(text));
}
const PRIVATE_DENY = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "saw guard: saw's pending approvals, redacted secrets and guard state are its own; no tool may read or change them. override: none (they hold your approvals and real secret values)" } };

const REVIEW_KEY_DENY = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "saw guard: the signing key in the saw home (~/.saw) signs saw's review records; no tool may read, list or change it, or glob there. Read settings with saw config get. override: none (it is what makes a signed verdict yours)" } };
const SAW_HOME_ASK = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "saw guard: this command goes into, lists or reads the saw home (~/.saw), where the signing key lives; approve it only if it can't reach the key. To read settings, use saw config get" } };
const sawHomeVerdict = (a: Access): Record<string, unknown> | undefined => (a === "deny" ? REVIEW_KEY_DENY : a === "ask" ? SAW_HOME_ASK : undefined);

// Read-only tools only need the review-key check, which needs no settings: the
// guard answers them before reading any settings file, so a broken file can't
// block reading and the check stays cheap on every Read, Grep and Glob.
export const READ_ONLY_TOOLS = ["Read", "Grep", "Glob", "LS", "NotebookRead"];

// null: not a read-only call, run the full guard.
export function readOnlyGuard(input: { tool_name?: string; tool_input?: unknown }): Record<string, unknown> | undefined | null {
  if (!READ_ONLY_TOOLS.includes(input.tool_name ?? "")) return null;
  return sawHomeVerdict(sawHomeAccess(input.tool_input, input.tool_name)) ?? (privateAccess(input.tool_input, input.tool_name) ? PRIVATE_DENY : undefined);
}

// Settings that can't be parsed: one typo must not lock the session. Calls that
// change something ask (so the file can still be fixed, and saw doctor run);
// anything else, subagents included, goes through. The review key stays denied.
export function unreadableSettingsGuard(input: { tool_name?: string; tool_input?: unknown }, problem: string): Record<string, unknown> | undefined {
  const key = sawHomeAccess(input.tool_input, input.tool_name);
  if (key) return sawHomeVerdict(key);
  if (!["", "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name ?? "")) return undefined;
  return { systemMessage: `saw guard: ${problem}`, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `saw guard: ${problem}; approve this call, or fix the file first` } };
}

type GuardInput = { tool_name?: string; session_id?: string; permission_mode?: unknown; agent_id?: unknown; agent_type?: unknown; tool_input?: { command?: unknown; file_path?: unknown; notebook_path?: unknown; subagent_type?: unknown; model?: unknown } };

// Plan 15 Part G: every deny says how to override it. Most reasons name their setting;
// those that don't get a pointer to where settings are changed.
const SETTING = /\b((?:safety|autonomy|features|branch|verify|routing|tdd|trail|tokens|context|pr|pre_pr|review|orchestrator|budgets|models|org)\.[\w.]+)/;
export function withOverride(reason: string): string {
  if (/override: /.test(reason)) return reason;
  const action = /^autonomy: (\w+)/.exec(reason)?.[1];
  const key = action ? `autonomy.actions.${action}` : SETTING.exec(reason)?.[1]?.replace(/\.$/, "");
  return `${reason}. override: ${key ?? "the setting named above"} (~/.saw/config.toml or workflow.local.toml; a committed workflow.toml can't loosen it)`;
}

const deny = (reason: string): Record<string, unknown> => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `saw guard: ${withOverride(reason)}` } });

// A deny the agent already saw in full this session comes back as one line: it still
// denies, it just doesn't repeat the whole explanation.
export function denyOnce(cwd: string, session: string | undefined, _input: unknown, out: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const h = out?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
  if (h?.permissionDecision !== "deny") return out;
  const reason = String(h.permissionDecisionReason ?? "");
  // Per agent: a subagent that starts cold sees the full text once too.
  const agent = typeof (_input as { agent_id?: unknown } | undefined)?.agent_id === "string" ? String((_input as { agent_id: string }).agent_id) : "main";
  if (once(cwd, session, "deny", `${agent}\u0000${reason}`, "1")) return out;
  const body = reason.replace(/^saw guard:\s*/, "");
  // The setting it names (safety.rm_rf, autonomy.actions.push, ...), else the start of the reason.
  const setting = /\b((?:safety|autonomy|branch|pr|routing|review|verify|budgets|features|models|style|checks)(?:\.[\w]+)+)\b/.exec(body)?.[1];
  const rule = setting ?? (body.length > 80 ? `${body.slice(0, 80)}...` : body);
  return { ...out, hookSpecificOutput: { ...h, permissionDecisionReason: `saw guard: denied again: ${rule} (the same deny as before; nothing changed)` } };
}

function guardHookOnce(layerConfig: Table, rawInput: GuardInput, cwd = process.cwd(), env: Record<string, string | undefined> = process.env, home?: string): Record<string, unknown> | undefined {
  const key = sawHomeAccess(rawInput.tool_input, rawInput.tool_name, cwd, env, home);
  if (key === "deny") return REVIEW_KEY_DENY;
  if (privateAccess(rawInput.tool_input, rawInput.tool_name)) return PRIVATE_DENY;
  // safety.redact: placeholders from redacted MCP output go back to their real values.
  const restored = restorePlaceholders(layerConfig, rawInput.session_id, rawInput.tool_input);
  const input: GuardInput = restored ? { ...rawInput, tool_input: restored } : rawInput;
  let out = guardDecision(layerConfig, input, cwd, env, home);
  if (key === "ask" && (out?.hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision !== "deny") out = SAW_HOME_ASK;
  if (!restored) return out;
  const hso = (out?.hookSpecificOutput ?? {}) as Record<string, unknown>;
  if (hso.permissionDecision === "deny") return out;
  return { ...(out ?? {}), hookSpecificOutput: { hookEventName: "PreToolUse", ...hso, updatedInput: { ...restored, ...((hso.updatedInput as Record<string, unknown> | undefined) ?? {}) } } };
}

function guardDecision(layerConfig: Table, input: GuardInput, cwd: string, env: Record<string, string | undefined>, home?: string): Record<string, unknown> | undefined {
  const t = input.tool_input;
  const shell = input.tool_name === "Bash" || input.tool_name === "PowerShell";
  // Plan 15 Part G: the owner's overrides. A plain one asks the user (where the mode can
  // show an ask); one chained, wrapped or sent to another session is denied.
  if (shell && typeof t?.command === "string") {
    const data = /\bclaude\b/.test(t.command) ? t.command : blankQuotedData(t.command);
    const o = overrideDecision(t.command, input.permission_mode, data, input.tool_name === "PowerShell");
    if (o) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: o.decision, permissionDecisionReason: `saw guard: ${o.reason}`, ...(o.command ? { updatedInput: { ...t, command: o.command } } : {}) } };
    // Any other shell call: an approval the user didn't give (a denied ask) lapses.
    clearApproval();
  } else if (input.tool_name && forwardsInput(input.tool_name) && carriesOverride(JSON.stringify(t ?? {}))) {
    return deny("an owner override (saw task waive|reopen|adopt|stop-reviews, saw context continue, saw adr unlock, saw branch allow) can't be sent to another session or terminal: only you run it, from Claude Code where you approve it. override: run it yourself");
  }
  // context.force_at: this session is held until /compact, /clear or saw context continue.
  const held = holdGuard(cwd, layerConfig, input);
  if (held) return deny(held);
  const edit = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name ?? "");
  if (edit) {
    const locked = adrLockGuard(cwd, input.tool_name!, t as Parameters<typeof adrLockGuard>[2]);
    if (locked) return deny(locked);
    const secret = hardcodedSecret(layerConfig, input.tool_name!, t as Parameters<typeof hardcodedSecret>[2], cwd);
    if (secret) return deny(secret);
  }
  if (shell && typeof t?.command === "string") {
    const adr = adrShellGuard(cwd, t.command);
    if (adr) return deny(adr);
    const attribution = attributionGuard(layerConfig, t.command);
    if (attribution) return deny(attribution.reason);
  }
  const reviewer = reviewerGuard(input);
  if (reviewer) return deny(reviewer.reason);
  // Identity (plan 01): with SAW_ROLE set, everything below runs on the role's narrower config.
  // A throw here would exit the hook non-zero, which Claude Code treats as allow:
  // fail closed instead.
  let who: ReturnType<typeof identity>;
  try {
    who = identity(layerConfig, input, cwd, env, home);
  } catch (e) {
    return deny(`role "${env.SAW_ROLE}" (SAW_ROLE) couldn't be resolved: ${(e as Error).message}. override: unset SAW_ROLE or fix the role file`);
  }
  if (who.verdict?.decision === "deny") return deny(who.verdict.reason);
  const config = who.config;
  // verify.max_review_rounds: a reviewer at its cap isn't launched again until the owner reopens or waives it.
  if (["Agent", "Task"].includes(input.tool_name ?? "") && signedMode(config)) {
    const check = reviewerCheck(t?.subagent_type);
    const task = check ? currentTask(cwd) : undefined;
    if (check && task && capReached(cwd, config, task, check)) {
      return deny(`${check} has used its review rounds (verify.max_review_rounds) without a pass.${capQuestion([check], cwd)} override: saw task reopen ${check} or saw task waive ${check} (you approve it)`);
    }
  }
  const wrongModel = ["Agent", "Task"].includes(input.tool_name ?? "") && t ? guardAgent(config, t) : undefined;
  // The PowerShell tool runs the same commands (git push, Remove-Item...): the same rules apply.
  const g: Verdict = input.tool_name === "PowerShell" && typeof t?.command === "string"
    ? strictestVerdict(guardCommand(config, t.command, cwd), branchNameGuard(config, normalise(blankQuotedData(t.command)), commandTarget(t.command, cwd)))
    : input.tool_name === "Bash" && typeof t?.command === "string"
    ? [guardCommand(config, t.command, cwd), routingBash(config, t.command, cwd, input.session_id), trailGuard(config, input, cwd)].reduce(strictestVerdict, branchNameGuard(config, normalise(blankQuotedData(t.command)), commandTarget(t.command, cwd)))
    : input.tool_name === "Grep"
      ? trailGuard(config, input, cwd)
    : edit
        ? strictestVerdict(strictestVerdict(strictestVerdict(typeof t?.file_path === "string" ? guardEdit(config, t.file_path, homedir(), cwd) : undefined, implementerEdit(config, input, cwd)), testsFirstEdit(config, editTarget(t), cwd)), routingEdit(config, editTarget(t), cwd, input.session_id))
        : undefined;
  const target = typeof t?.file_path === "string" ? t.file_path : typeof t?.notebook_path === "string" ? t.notebook_path : undefined;
  const g2 = strictestVerdict(g ?? baseBranchGuard(config, input.tool_name ?? "", typeof t?.command === "string" ? t.command : "", cwd, undefined, target), who.verdict);
  if (!g2 && wrongModel && t) {
    // No permission decision: the call keeps its usual prompt, only the model changes.
    return { systemMessage: `saw guard: ${wrongModel.note}`, hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...t, model: wrongModel.model } } };
  }
  if (!g2) {
    const rewritten = input.tool_name === "Bash" && typeof t?.command === "string" ? rewriteCommand(config, t.command) : undefined;
    // No permission decision: the rewritten command still goes through the usual prompt.
    return rewritten ? { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...t, command: rewritten } } } : undefined;
  }
  if (g2.decision === "deny") return deny(g2.reason);
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: g2.decision, permissionDecisionReason: `saw guard: ${g2.reason}` } };
}

// One decision, one set of git answers (withGitMemo): the guard runs on every tool call.
export const guardHook = (...a: Parameters<typeof guardHookOnce>): ReturnType<typeof guardHookOnce> => withGitMemo(() => guardHookOnce(...a));

// Also inside a quoted `bash -c "git commit ..."`.
const COMMIT = /(?:^|[;&|\n("'`]\s*)git\s+(?:(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?)\s+)*commit\b/;

// features.branch_guard: no commit on [branch].base, and no edit there while a
// non-trivial task is open. Asks git only for those calls.
export function baseBranchGuard(config: Table, tool: string, command: string, cwd: string, branch?: (cwd: string) => string, filePath?: string): Verdict {
  if (!((config.features ?? {}) as Record<string, boolean>).branch_guard) return undefined;
  const s = branchSettings(config, cwd);
  const edit = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool);
  const commit = (tool === "Bash" || tool === "PowerShell") && COMMIT.test(command);
  if (!edit && !commit) return undefined;
  if (edit) {
    // Only files in this repo: plan files and memory under ~/.claude stay writable.
    const rel = relative(resolvePath(cwd), resolvePath(cwd, filePath ?? ""));
    if (!filePath || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
    const task = currentTask(cwd);
    const away = !task ? worktreeTask(cwd) : undefined;
    if (away) {
      const current = (branch ?? currentBranch)(cwd);
      if (current && onBase(current, s.base)) return { decision: "deny", reason: `features.branch_guard: the task is open in worktree ${away.path} (${away.name}); edit the files there, not on ${current}` };
      return undefined;
    }
    if (!task || task.tier === "trivial") return undefined;
  }
  const current = (branch ?? currentBranch)(cwd);
  if (!current || !onBase(current, s.base)) return undefined;
  return { decision: "deny", reason: `features.branch_guard: on ${current}; branch off ${s.base} first (saw task start --branch <type>/<kebab>, or git switch -c <type>/<kebab>)` };
}
