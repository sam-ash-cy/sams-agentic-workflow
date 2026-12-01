// The org module's entry point (ADR 0005). saw core runs this as a separate process only
// when org.enabled is on (cli/src/org-gate.ts), with JSON on stdin:
//   identity                      {config, input, cwd, home?, role} -> {role, actions, verdict}
//   role|team|process|org lint    {config, cwd}                     -> human output, exit code
//   board|msg|bus ...             {config, cwd}                     -> the bus and board (plan 02)
//   org tick|run|stop|status      {config, cwd}                     -> the dispatcher (plan 03, dispatch.ts)
// Core trusts nothing it gets back beyond tightening autonomy.actions, so this file can't
// widen what the guard allows.

import { readFileSync } from "node:fs";
import { busCommand } from "./bus-commands";
import { orgCommand } from "./commands";
import { orgDispatch } from "./dispatch";
import { identity } from "./identity";

async function main(argv: string[]): Promise<number> {
  const [command, sub, key] = argv;
  let payload: { config?: Record<string, unknown>; input?: Record<string, unknown>; cwd?: string; home?: string; role?: string };
  try {
    payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    console.error("saw-org: stdin isn't JSON");
    return 2;
  }
  const config = payload.config ?? {};
  const cwd = payload.cwd ?? process.cwd();
  if (command === "identity") {
    const r = identity(config, payload.input ?? {}, cwd, { SAW_ROLE: payload.role }, payload.home);
    const actions = ((r.config.autonomy ?? {}) as { actions?: unknown }).actions ?? null;
    console.log(JSON.stringify({ role: r.role ?? null, actions, verdict: r.verdict ?? null }));
    return 0;
  }
  if (command === "board" || command === "msg" || command === "bus") return busCommand(argv, cwd, config);
  if (command === "org" && ["tick", "run", "stop", "status"].includes(sub ?? "")) return orgDispatch(sub, argv.slice(2), cwd, config);
  if (!command) {
    console.error("saw-org: no command");
    return 2;
  }
  return orgCommand(command, sub, key, cwd, config);
}

process.exitCode = await main(process.argv.slice(2));
