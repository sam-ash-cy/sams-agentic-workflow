// The machine's signing key: an HMAC key that signs the reviewer subagents'
// verdicts and the owner's approvals, so the agent can't forge either.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readIfExists } from "./fs";

// The key lives outside the project, where saw guard denies edits
// (edit_global) and any tool call that names it, so the agent can't sign a
// forged record. Created on first use; never committed, never printed.
export const REVIEW_KEY = "review-key";
export const reviewKeyPath = (home = process.env.SAW_HOME ?? join(homedir(), ".saw")): string => join(home, REVIEW_KEY);

function reviewKey(create: boolean): Buffer | undefined {
  const path = reviewKeyPath();
  const stored = readIfExists(path);
  if (stored !== undefined) return Buffer.from(stored.trim(), "hex");
  if (!create) return undefined;
  mkdirSync(dirname(path), { recursive: true });
  const key = randomBytes(32);
  try {
    // wx: never replace a key another process created in the meantime.
    writeFileSync(path, key.toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return Buffer.from(readFileSync(path, "utf8").trim(), "hex");
  }
  return key;
}

// HMAC-SHA256 of a payload with the machine's key. create: make the key on first use.
export function keyedDigest(payload: string, create: boolean): string | undefined {
  const key = reviewKey(create);
  return key ? createHmac("sha256", key).update(payload).digest("hex") : undefined;
}

// Constant-time comparison of two hex digests.
export function sameDigest(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || !/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) return false;
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
// A review report's `verdict: pass|fail` line.
export const reportVerdict = (report: string): "pass" | "fail" | undefined =>
  (/^\s*verdict:\s*(pass|fail)\b/im.exec(report)?.[1]?.toLowerCase() as "pass" | "fail" | undefined);
