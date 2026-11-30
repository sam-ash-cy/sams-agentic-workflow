// Budget accounting (plan 03 step 6): every finished run appends one line to
// .saw/org/ledger.jsonl; today's spend per role, team and the business is summed from it.
// The dispatcher stops picking a role, team or business at its cap (hard stop).

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Spend } from "./dispatcher";

export interface LedgerLine {
  at: string;
  role: string;
  team?: string;
  item?: string;
  runner: string;
  usd: number;
  tokens: number;
  exit: string;
}

export const ledgerPath = (cwd: string): string => join(cwd, ".saw", "org", "ledger.jsonl");

export function recordRun(cwd: string, line: LedgerLine): void {
  mkdirSync(join(cwd, ".saw", "org"), { recursive: true });
  appendFileSync(ledgerPath(cwd), JSON.stringify(line) + "\n");
}

export function readLedger(cwd: string): LedgerLine[] {
  if (!existsSync(ledgerPath(cwd))) return [];
  return readFileSync(ledgerPath(cwd), "utf8").split("\n").flatMap((l) => {
    try {
      const v = JSON.parse(l) as LedgerLine;
      return typeof v.role === "string" && typeof v.usd === "number" && typeof v.at === "string" ? [v] : [];
    } catch {
      return [];
    }
  });
}

// Today's spend (UTC day), by role, team and in total.
export function spendToday(cwd: string, now = new Date()): Spend {
  const day = now.toISOString().slice(0, 10);
  const spend: Spend = { roles: {}, teams: {}, business: 0 };
  for (const l of readLedger(cwd)) {
    if (!l.at.startsWith(day)) continue;
    spend.roles[l.role] = (spend.roles[l.role] ?? 0) + l.usd;
    if (l.team) spend.teams[l.team] = (spend.teams[l.team] ?? 0) + l.usd;
    spend.business += l.usd;
  }
  return spend;
}
