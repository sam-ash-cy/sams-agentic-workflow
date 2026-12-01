// What a bus record must look like (plan 02). Every reader checks records against this:
// the local thread store, the git merge and the github pull. Anything that doesn't match
// is dropped, never repaired, so a peer or a commenter can't slip in a half-formed message.

import { secretLabels } from "../../../cli/src/core-api";

export const TYPES = ["request", "reply", "handoff", "decision", "review", "escalation", "status"] as const;
export type MessageType = (typeof TYPES)[number];
export const TRUST = ["internal", "external"] as const;
export type Trust = (typeof TRUST)[number];
export const MESSAGE_ID = /^msg_[0-9a-z]{6,40}$/;
export const THREAD_ID = /^thr_[0-9a-z_-]{1,64}$/;
const ITEM_REF = /^(?:gol|epc|itm)_[0-9a-z]{6,40}$/;
export const MAX_BODY = 64 * 1024;

// Bus-only secret patterns, on top of saw sanitize's list (which they don't change):
// a JWT, and a URL with a user and password in it.
const BUS_SECRETS: [string, RegExp][] = [
  ["JWT", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["URL with credentials", /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{1,128}:[^\s/@]{1,256}@[^\s/@]+/i],
];

export const busSecretLabels = (text: string): string[] => [...secretLabels(text), ...BUS_SECRETS.filter(([, re]) => re.test(text)).map(([label]) => label)];

export const isTime = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const name = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\r\n]/.test(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 1024);

// A message, well formed and (when thread is given) on that thread.
export function validMessage(r: Record<string, unknown>, thread?: string): boolean {
  return (
    typeof r.id === "string" && MESSAGE_ID.test(r.id) &&
    isTime(r.ts) &&
    typeof r.thread === "string" && THREAD_ID.test(r.thread) && (thread === undefined || r.thread === thread) &&
    (r.item === undefined || (typeof r.item === "string" && ITEM_REF.test(r.item))) &&
    name(r.from) && name(r.to) &&
    (TYPES as readonly unknown[]).includes(r.type) &&
    (TRUST as readonly unknown[]).includes(r.trust) &&
    typeof r.body === "string" && Buffer.byteLength(r.body) <= MAX_BODY &&
    strings(r.artifacts) &&
    typeof r.needs_ack === "boolean" &&
    (r.architectural === undefined || typeof r.architectural === "boolean")
  );
}

export const validAck = (r: Record<string, unknown>): boolean => typeof r.ack === "string" && MESSAGE_ID.test(r.ack) && name(r.by) && isTime(r.ts);

// A message from a peer, as this copy will keep it: undefined if malformed or holding a
// secret. A message claiming to come from the human is external: a peer can't speak for them.
export function acceptRemoteMessage(r: Record<string, unknown>, thread: string): Record<string, unknown> | undefined {
  if (!validMessage(r, thread)) return undefined;
  if (busSecretLabels(r.body as string).length) return undefined;
  return r.from === "human" ? { ...r, trust: "external" } : r;
}
