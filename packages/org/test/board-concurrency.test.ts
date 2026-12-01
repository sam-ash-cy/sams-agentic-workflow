// Plan 02 acceptance 1: N real `saw board claim` processes on one item, exactly one
// winner, 50 times. Every spawn is bounded by a timeout; nothing sleeps or reads stdin.

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../../../cli/src/defaults";
import { addItem, getItem } from "../src/board";

const MAIN = join(import.meta.dir, "..", "..", "..", "cli", "src", "main.ts");
const N = 4;
const RUNS = 50;

async function claim(dir: string, id: string, who: string): Promise<{ code: number; err: string }> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  // Run as from the owner's shell, not inside Claude Code (who() pins that to solo).
  for (const k of ["SAW_ROLE", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]) delete env[k];
  const p = Bun.spawn(["bun", MAIN, "board", "claim", id, "--as", who], { cwd: dir, env, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 20_000 });
  const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  return { code, err };
}

test(`acceptance 1: ${N} processes claim one item, exactly one wins (${RUNS} runs)`, async () => {
  const dir = mkdtempSync(join(tmpdir(), "saw-claim-"));
  writeFileSync(join(dir, "workflow.toml"), "[org]\nenabled = true\n");
  for (let run = 0; run < RUNS; run++) {
    const item = addItem(dir, { ...DEFAULTS }, { title: `race ${run}` }, new Date());
    const results = await Promise.all(Array.from({ length: N }, (_, i) => claim(dir, item.id, `r${i}`)));
    const winners = results.filter((r) => r.code === 0).length;
    expect({ run, winners }).toEqual({ run, winners: 1 });
    // Every loser lost the race cleanly: refused because the item is claimed, not crashed.
    for (const r of results.filter((x) => x.code !== 0)) expect({ run, code: r.code, err: r.err }).toEqual({ run, code: 1, err: expect.stringMatching(/is claimed by r\d/) });
    const after = getItem(dir, item.id)!;
    expect(after.state).toBe("claimed");
    expect(after.rev).toBe(2);
  }
}, 300_000);
