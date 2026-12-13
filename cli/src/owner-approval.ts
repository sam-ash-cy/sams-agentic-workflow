// Plan 15 Part G: the owner's overrides run from the app, approved in Claude Code's own
// permission prompt. saw guard answers a plain override command with a native `ask` and
// arms one signed approval for exactly that command; the CLI uses it up when it runs.
// No prompt text, and no other tool's input, can carry an override.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { keyedDigest, sameDigest } from "./signing-key";

// The permission modes where an `ask` reaches the user. auto, bypassPermissions and
// dontAsk can let it through or turn it into a deny without them, and an unknown mode
// can't be trusted, so those fall back to the owner's own terminal.
export const ASK_MODES = ["default", "acceptEdits", "plan"];

// The override commands, as words after `saw`.
const OVERRIDES = [["task", "waive"], ["task", "reopen"], ["task", "adopt"], ["task", "stop-reviews"], ["context", "continue"], ["adr", "unlock"], ["branch", "allow"]];

// Any mention of one, quotes and escapes stripped: `saw task wa""ive`, `bash -c "saw ..."`.
const CARRIED = /(?:\bsaw|main\.ts)\S*\s+(?:task\s+(?:waive|reopen|adopt|stop-reviews)|context\s+continue|adr\s+unlock|branch\s+allow)\b/;
export const carriesOverride = (text: string): boolean => CARRIED.test(text.replace(/["'`\\^]/g, ""));

// The words of a plain, unchained override command after the saw program (or undefined):
// the program and its two command words unquoted, no separators, redirects or substitutions.
export function directOverride(command: string): string[] | undefined {
  const tokens: { text: string; quoted: boolean }[] = [];
  let cur = "";
  let quoted = false;
  let open = false;
  let quote: string | undefined;
  for (const ch of command.trim()) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = true;
      open = true;
      continue;
    }
    if (/[;&|<>`$(){}\n\r\\^]/.test(ch) && !(ch === "\\" && tokens.length === 0)) return undefined;
    if (/\s/.test(ch)) {
      if (open) tokens.push({ text: cur, quoted });
      cur = "";
      quoted = false;
      open = false;
      continue;
    }
    cur += ch;
    open = true;
  }
  if (quote) return undefined;
  if (open) tokens.push({ text: cur, quoted });
  const [program, a, b] = tokens;
  if (!program || !a || !b || a.quoted || b.quoted) return undefined;
  if (!/^saw(\.cmd|\.exe|\.ps1)?$/i.test(basename(program.text.replace(/\\/g, "/")))) return undefined;
  if (!OVERRIDES.some(([x, y]) => a.text === x && b.text === y)) return undefined;
  return tokens.slice(1).map((t) => t.text);
}

export const approvalPath = (home = process.env.SAW_HOME ?? join(homedir(), ".saw")): string => join(home, "override-approval.json");

// How long an approved ask stays usable: the command runs right after the user approves it.
const TTL_MS = 15 * 60 * 1000;

interface Approval {
  at: string;
  argv: string[];
  nonce: string;
  sig: string;
}
const payload = (at: string, argv: string[], nonce: string): string => JSON.stringify(["approve", at, argv, nonce]);
const hashNonce = (secret: string): string => createHash("sha256").update(secret).digest("hex");

// The approved command carries a one-time secret (SAW_APPROVAL) that saw guard writes into
// it through updatedInput; the approval file keeps only its hash. Another saw process the
// agent started (a background loop polling for the approval) doesn't have it.
export const APPROVAL_ENV = "SAW_APPROVAL";

// The guard, when it asks: one approval for exactly this command, replacing any other.
// Returns the secret the approved command must carry.
export function armApproval(argv: string[], now = new Date()): string {
  const at = now.toISOString();
  const secret = randomBytes(32).toString("hex");
  const nonce = hashNonce(secret);
  const path = approvalPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ at, argv, nonce, sig: keyedDigest(payload(at, argv, nonce), true)! }) + "\n", { mode: 0o600 });
  return secret;
}

// The command as it runs once approved: the secret in its environment.
export const carrySecret = (command: string, secret: string, powershell: boolean): string =>
  powershell ? `$env:${APPROVAL_ENV}='${secret}'; ${command.trim()}` : `${APPROVAL_ENV}=${secret} ${command.trim()}`;

// The guard, on any other shell call: an ask the user denied must not linger.
export function clearApproval(): void {
  const path = approvalPath();
  if (existsSync(path)) rmSync(path, { force: true });
}

// The CLI: true (and the approval used up) only for a signed, fresh approval of exactly argv.
export function consumeApproval(argv: string[], secret = process.env[APPROVAL_ENV], now = new Date()): boolean {
  if (!secret) return false;
  let a: Approval;
  try {
    a = JSON.parse(readFileSync(approvalPath(), "utf8")) as Approval;
  } catch {
    return false;
  }
  if (typeof a?.at !== "string" || !Array.isArray(a.argv) || typeof a.nonce !== "string" || typeof a.sig !== "string") return false;
  if (!sameDigest(a.sig, keyedDigest(payload(a.at, a.argv, a.nonce), false))) return false;
  if (!sameDigest(a.nonce, hashNonce(secret))) return false;
  const age = now.getTime() - Date.parse(a.at);
  if (!(age >= 0 && age <= TTL_MS)) return false;
  if (a.argv.length !== argv.length || a.argv.some((w, i) => w !== argv[i])) return false;
  rmSync(approvalPath(), { force: true });
  return true;
}

// The guard's answer to an override in a shell call. undefined: not an override at all.
export function overrideDecision(command: string, mode: unknown, data: string, powershell = false): { decision: "ask" | "deny"; reason: string; command?: string } | undefined {
  const argv = directOverride(command);
  if (!argv) {
    if (!carriesOverride(data)) return undefined;
    clearApproval();
    return { decision: "deny", reason: "an owner override (saw task waive|reopen|adopt|stop-reviews, saw context continue, saw adr unlock, saw branch allow) runs only as a command of its own, which you approve: never chained, quoted, wrapped or passed to another program. override: run it on its own, and approve it when Claude Code asks" };
  }
  const cmd = `saw ${argv.join(" ")}`;
  if (typeof mode === "string" && ASK_MODES.includes(mode)) {
    const secret = armApproval(argv);
    return { decision: "ask", reason: `\`${cmd}\` is your override: it runs only if you approve it here`, command: carrySecret(command, secret, powershell) };
  }
  clearApproval();
  return { decision: "deny", reason: `\`${cmd}\` is your override, and this permission mode (${typeof mode === "string" ? mode : "unknown"}) can't show you an approval prompt. override: run \`${cmd}\` in your own terminal, outside Claude Code, or switch to the default permission mode` };
}

// Tools that send text to another session or a terminal: an override in their input is
// one session approving on another's behalf.
const SENDERS = /^(SendMessage|mcp__.*(send_message|start_session|run_in_terminal).*)$/;
export const forwardsInput = (tool: string): boolean => SENDERS.test(tool);
