// `saw guard`: a PreToolUse hook that enforces [safety] and [autonomy]
// mechanically, instead of relying on instructions. "never" denies, "ask"
// hands the decision to the user, anything else allows.

import { homedir } from "node:os";
import { isAbsolute, relative, resolve as resolvePath, sep } from "node:path";
import { autoActionGuard, branchNameGuard, branchSettings, currentBranch, onBase, worktreeTask } from "./branch";
import type { Table } from "./defaults";
import { currentTask, withGitMemo } from "./task";
import { guardAgent, implementerEdit } from "./model-guard";
import { testsFirstEdit } from "./tests-first";
import { routingBash, routingEdit } from "./routing-guard";
import { trailGuard } from "./trail";
import { capQuestion, capReached, isWaiveCommand, reviewerCheck, reviewerGuard, signedMode } from "./signed-review";
import { verifyBlock } from "./verify-guard";
import { commandTarget } from "./command-target";
import { REVIEW_KEY } from "./review-session";
import { identity } from "./org-gate";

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
  // The [review_session] sub-session; one after the other, so features.parallel_sessions doesn't apply.
  spawn_review: /\b(saw|main\.ts)\s+review-session\s+run\b(?!.*--dry-run)/,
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
const CONFIG_EDIT = /\b(saw|main\.ts)\s+config\s+(set|unset)\s+(\S+\s+)*["']?((safety|autonomy|features|routing\.mode)\b|verify\.)/;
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

export function guardCommand(config: Table, command: string, cwd = process.cwd(), skipVerify = false): Verdict {
  const full = normalise(command);
  // Secrets and settings checks see the whole line: a quoted path is still a path.
  const cmd = normalise(blankQuotedData(command));
  const safety = (config.safety ?? {}) as Safety;
  for (const pattern of safety.deny ?? []) {
    if (pattern && cmd.includes(normalise(pattern))) return { decision: "deny", reason: `"${pattern}" is on the safety.deny list` };
  }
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
  const levels: Record<string, string | undefined> = { ...actions, push: strictest(safety.push, actions.push), bus_push: strictest(safety.push, actions.push), spawn_review: actions.spawn_sessions, spawn_org: actions.spawn_sessions };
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
  return undefined;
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

// Returns the hook's JSON output, or undefined to let the call through.
// ~/.saw/review-key signs saw's own review records (verify.require_review_evidence
// = review_session). Any tool call that names it, or globs inside a .saw folder
// from the shell (cat ~/.saw/r*), is denied whatever the settings say: an agent
// holding the key could sign a review that never ran.
const REVIEW_KEY_ACCESS = [new RegExp(REVIEW_KEY), /\.saw[\\/]+\S*[*?[]/];

// Only fields that name what a tool touches: paths, globs and shell commands. Prompts,
// descriptions, messages, file contents and Grep's regex only mention text (the
// subagent a prompt starts is guarded on its own tool calls).
const PATH_FIELDS = ["file_path", "path", "notebook_path", "glob", "command"];

export function reviewKeyAccess(toolInput: unknown, toolName?: string): boolean {
  if (typeof toolInput !== "object" || !toolInput) return false;
  const input = toolInput as Record<string, unknown>;
  // Glob's pattern is a path glob; Grep's is a regex over file contents.
  const fields = toolName === "Grep" ? PATH_FIELDS : [...PATH_FIELDS, "pattern"];
  const text = fields.map((f) => input[f]).filter((v): v is string => typeof v === "string").join("\n");
  return REVIEW_KEY_ACCESS.some((re) => re.test(text));
}

const REVIEW_KEY_DENY = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "saw guard: ~/.saw/review-key signs saw's review records; no tool may read, list or change it" } };

// Read-only tools only need the review-key check, which needs no settings: the
// guard answers them before reading any settings file, so a broken file can't
// block reading and the check stays cheap on every Read, Grep and Glob.
export const READ_ONLY_TOOLS = ["Read", "Grep", "Glob", "LS", "NotebookRead"];

// null: not a read-only call, run the full guard.
export function readOnlyGuard(input: { tool_name?: string; tool_input?: unknown }): Record<string, unknown> | undefined | null {
  if (!READ_ONLY_TOOLS.includes(input.tool_name ?? "")) return null;
  return reviewKeyAccess(input.tool_input, input.tool_name) ? REVIEW_KEY_DENY : undefined;
}

// Settings that can't be parsed: one typo must not lock the session. Calls that
// change something ask (so the file can still be fixed, and saw doctor run);
// anything else, subagents included, goes through. The review key stays denied.
export function unreadableSettingsGuard(input: { tool_name?: string; tool_input?: unknown }, problem: string): Record<string, unknown> | undefined {
  if (reviewKeyAccess(input.tool_input, input.tool_name)) return REVIEW_KEY_DENY;
  if (!["", "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name ?? "")) return undefined;
  return { systemMessage: `saw guard: ${problem}`, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `saw guard: ${problem}; approve this call, or fix the file first` } };
}

function guardHookOnce(layerConfig: Table, input: { tool_name?: string; session_id?: string; agent_id?: unknown; agent_type?: unknown; tool_input?: { command?: unknown; file_path?: unknown; notebook_path?: unknown; subagent_type?: unknown; model?: unknown } }, cwd = process.cwd(), env: Record<string, string | undefined> = process.env, home?: string): Record<string, unknown> | undefined {
  const t = input.tool_input;
  if (reviewKeyAccess(t, input.tool_name)) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "saw guard: ~/.saw/review-key signs saw's review records; no tool may read, list or change it" } };
  }
  // saw task waive is the owner's override of a review: never the agent's.
  if ((input.tool_name === "Bash" || input.tool_name === "PowerShell") && typeof t?.command === "string" && isWaiveCommand(t.command)) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "saw guard: only you can waive a check or reopen a capped review. Run `saw task waive <check> --reason \"<why>\"` or `saw task reopen <check>` yourself, in your own terminal" } };
  }
  const reviewer = reviewerGuard(input);
  if (reviewer) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `saw guard: ${reviewer.reason}` } };
  // Identity (plan 01): with SAW_ROLE set, everything below runs on the role's narrower config.
  // A throw here would exit the hook non-zero, which Claude Code treats as allow:
  // fail closed instead.
  let who: ReturnType<typeof identity>;
  try {
    who = identity(layerConfig, input, cwd, env, home);
  } catch (e) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `saw guard: role "${env.SAW_ROLE}" (SAW_ROLE) couldn't be resolved: ${(e as Error).message}` } };
  }
  if (who.verdict?.decision === "deny") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `saw guard: ${who.verdict.reason}` } };
  const config = who.config;
  // verify.max_review_rounds: a reviewer at its cap isn't launched again until the owner reopens or waives it.
  if (["Agent", "Task"].includes(input.tool_name ?? "") && signedMode(config)) {
    const check = reviewerCheck(t?.subagent_type);
    const task = check ? currentTask(cwd) : undefined;
    if (check && task && capReached(cwd, config, task, check)) {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `saw guard: ${check} has used its review rounds (verify.max_review_rounds) without a pass.${capQuestion([check], cwd)}` } };
    }
  }
  const edit = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name ?? "");
  const wrongModel = ["Agent", "Task"].includes(input.tool_name ?? "") && t ? guardAgent(config, t) : undefined;
  const g: Verdict = input.tool_name === "Bash" && typeof t?.command === "string"
    ? [branchNameGuard(config, normalise(blankQuotedData(t.command)), commandTarget(t.command, cwd)), routingBash(config, t.command, cwd, input.session_id), trailGuard(config, input, cwd)].reduce(strictestVerdict, guardCommand(config, t.command, cwd))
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
  const commit = tool === "Bash" && COMMIT.test(command);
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
