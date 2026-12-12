// safety.redact (plan 15, folded from the secrets-redactor mod, secrets only):
// - saw guard denies an edit that hardcodes a new secret into a file (not .env files,
//   and not a secret the file already held);
// - `saw redact-hook` (PostToolUse) hides secrets in MCP tool output behind placeholders
//   like «SECRET_1», which the guard swaps back into the next tool's input. A hook can't
//   rewrite a built-in tool's output (Bash, Read...), so there the agent is told not to
//   repeat what it saw;
// - the placeholders live in $SAW_HOME/redact/<session>.json, which no tool may read.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Table } from "./defaults";

export interface Hit {
  start: number;
  end: number;
  value: string;
}

type Rule = { re: RegExp; group?: number; check?: (v: string) => boolean };

const RULES: readonly Rule[] = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { re: /\bwhsec_[A-Za-z0-9]{20,}\b/g },
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // scheme://user:PASSWORD@host: only the password.
  { re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{3,})@/gi, group: 1, check: (v) => !isPlaceholderish(v) },
  // NAME_KEY=value / token: "value": only the value, and only when it looks random.
  { re: /\b[A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d|pwd|credential|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?([^\s"'`,;)}\]]{12,})/gi, group: 1, check: looksRandom },
];

const PLACEHOLDER = /«SECRET_\d+»/;
const PLACEHOLDERS = /«SECRET_\d+»/g;

function isPlaceholderish(v: string): boolean {
  return PLACEHOLDER.test(v) || /^(?:\$\{?|<|\{\{|%|process\.env|env\(|os\.environ|getenv)/i.test(v) || /^(?:x+|\*+|changeme|password|secret|your[-_].*|example.*|placeholder.*|dummy.*|test.*)$/i.test(v);
}

function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Code, not a literal: a call, index, generic or block, or a member chain like a.b.c.
function isCodeExpression(v: string): boolean {
  return /^(?:new\s+|await\s+|!)?[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\s*(?:\(|\[|<[A-Za-z]|\?\.)/.test(v) || /^\(?[\w$,\s]*\)?\s*=>/.test(v) || /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v);
}

// A name built from words (randomBytes, ANTHROPIC_API_KEY), not a random string.
function isWordyIdentifier(v: string): boolean {
  if (!/^[A-Za-z_$][\w$-]*$/.test(v)) return false;
  const parts = v.split(/[_$\d-]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  return parts.length > 0 && parts.every((p) => p.length >= 2) && v.replace(/[_$\d-]/g, "").length / parts.length >= 3;
}

// Base64 that decodes to readable text, e.g. a fixture.
function isEncodedText(v: string): boolean {
  if (v.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
  try {
    const s = atob(v);
    return /^[\x20-\x7e\t\r\n]+$/.test(s) && /[ _-]/.test(s);
  } catch {
    return false;
  }
}

// A KEY= value worth hiding: a random-looking literal, not code, a name, a hash, UUID, path or placeholder.
function looksRandom(v: string): boolean {
  if (isPlaceholderish(v) || isCodeExpression(v) || isWordyIdentifier(v)) return false;
  if (/^[0-9a-f]{7,64}$/i.test(v)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return false;
  if (/^(?:[.~]?\/|[A-Za-z]:\\|\\\\|[a-z][a-z0-9+.-]*:\/\/)/i.test(v) || /\.[a-z]{1,5}$/i.test(v)) return false;
  if (isEncodedText(v)) return false;
  if (/^[a-z]+(?:[._-][a-z]+)*$/i.test(v)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(v)).length;
  return classes >= 2 && entropy(v) >= 3.5;
}

// Every non-overlapping secret in text, earliest and longest first.
export function detectSecrets(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      const value = rule.group === undefined ? m[0] : m[rule.group];
      if (value === undefined || PLACEHOLDER.test(value)) continue;
      if (rule.check && !rule.check(value)) continue;
      const at = (m.index ?? 0) + (rule.group === undefined ? 0 : m[0].lastIndexOf(value));
      hits.push({ start: at, end: at + value.length, value });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Hit[] = [];
  for (const h of hits) {
    const last = kept[kept.length - 1];
    if (last === undefined || h.start >= last.end) kept.push(h);
  }
  return kept;
}

// Calls fn on every string inside a JSON-like value, rebuilding it.
function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)]));
  return v;
}

const strings = (v: unknown): string[] => {
  const out: string[] = [];
  mapStrings(v, (s) => (out.push(s), s));
  return out;
};

export const redactOn = (config: Table): boolean => ((config.safety ?? {}) as { redact?: boolean }).redact !== false;

// .env files hold secrets by design; their example and template variants don't count.
const SECRET_FILE = /(^|[\\/])\.env(\.(?!example$|sample$|template$|dist$)[^\\/]*)?$/i;

interface EditInput {
  file_path?: unknown;
  content?: unknown;
  old_string?: unknown;
  new_string?: unknown;
  edits?: unknown;
}

// saw guard: the deny reason for an edit that hardcodes a new secret, or undefined.
export function hardcodedSecret(config: Table, tool: string, t: EditInput | undefined, cwd: string): string | undefined {
  if (!redactOn(config) || !t || !["Write", "Edit", "MultiEdit"].includes(tool)) return undefined;
  const path = typeof t.file_path === "string" ? t.file_path : "";
  if (SECRET_FILE.test(path)) return undefined;
  let added = "";
  let removed = "";
  if (tool === "Write") {
    added = typeof t.content === "string" ? t.content : "";
    try {
      // A rewrite keeps what the file already held: only secrets it lacked are new.
      removed = readFileSync(resolve(cwd, path), "utf8");
    } catch {
      // A new file.
    }
  } else {
    const edits = tool === "MultiEdit" && Array.isArray(t.edits) ? (t.edits as EditInput[]) : [t];
    added = edits.map((e) => String(e.new_string ?? "")).join("\n");
    removed = edits.map((e) => String(e.old_string ?? "")).join("\n");
  }
  const before = new Set(detectSecrets(removed).map((h) => h.value));
  const found = detectSecrets(added).filter((h) => !before.has(h.value));
  if (!found.length) return undefined;
  return `this ${tool} would hardcode ${found.length} secret(s) into ${path || "a file"}. Read it from an environment variable instead (process.env.NAME), and put a placeholder such as NAME=your-key-here in .env.example. override: safety.redact (~/.saw/config.toml or workflow.local.toml)`;
}

interface Vault {
  byValue: Record<string, string>;
  byToken: Record<string, string>;
  count: number;
}

export const vaultDir = (home = process.env.SAW_HOME ?? join(homedir(), ".saw")): string => join(home, "redact");
const safeSession = (s: string | undefined): string => (s ?? "unknown").replace(/[^\w.-]/g, "_").replace(/^\.+/, "_") || "unknown";
const vaultPath = (session: string | undefined): string => join(vaultDir(), `${safeSession(session)}.json`);

function readVault(session: string | undefined): Vault {
  try {
    const v = JSON.parse(readFileSync(vaultPath(session), "utf8")) as Vault;
    if (v && typeof v.byValue === "object" && typeof v.byToken === "object") return v;
  } catch {
    // None yet.
  }
  return { byValue: {}, byToken: {}, count: 0 };
}

function writeVault(session: string | undefined, vault: Vault): void {
  mkdirSync(vaultDir(), { recursive: true });
  writeFileSync(vaultPath(session), JSON.stringify(vault) + "\n", { mode: 0o600 });
}

// PostToolUse: placeholders in MCP output; a warning for built-in tools.
export function redactHook(_cwd: string, config: Table, input: { session_id?: string; tool_name?: string; tool_response?: unknown }): Record<string, unknown> | undefined {
  if (!redactOn(config) || input.tool_response === undefined) return undefined;
  const hits = strings(input.tool_response).flatMap((s) => detectSecrets(s));
  if (!hits.length) return undefined;
  if (!(input.tool_name ?? "").startsWith("mcp__")) {
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `saw: this output holds ${hits.length} secret(s). Don't repeat, log or write them anywhere; refer to them by where they came from, and keep secrets in environment variables.` } };
  }
  const vault = readVault(input.session_id);
  for (const h of hits) {
    if (vault.byValue[h.value]) continue;
    const token = `«SECRET_${++vault.count}»`;
    vault.byValue[h.value] = token;
    vault.byToken[token] = h.value;
  }
  writeVault(input.session_id, vault);
  const hidden = mapStrings(input.tool_response, (s) => {
    let out = "";
    let at = 0;
    for (const h of detectSecrets(s)) {
      out += s.slice(at, h.start) + (vault.byValue[h.value] ?? h.value);
      at = h.end;
    }
    return out + s.slice(at);
  });
  return {
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      updatedMCPToolOutput: hidden,
      additionalContext: `saw: ${hits.length} secret(s) in this output were replaced with placeholders like «SECRET_1». Use them as they are in later tool calls; saw swaps the real values back in before the tool runs.`,
    },
  };
}

// saw guard: the tool input with placeholders swapped back, or undefined when it has none.
export function restorePlaceholders(config: Table, session: string | undefined, toolInput: unknown): Record<string, unknown> | undefined {
  if (!redactOn(config) || !toolInput || typeof toolInput !== "object") return undefined;
  if (!strings(toolInput).some((s) => PLACEHOLDER.test(s))) return undefined;
  const vault = readVault(session);
  let changed = false;
  const out = mapStrings(toolInput, (s) => s.replace(PLACEHOLDERS, (t) => {
    const v = vault.byToken[t];
    if (v === undefined) return t;
    changed = true;
    return v;
  })) as Record<string, unknown>;
  return changed ? out : undefined;
}
