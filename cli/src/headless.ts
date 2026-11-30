// Launching a headless claude (extracted from autopilot.ts for plan 03): the argv, the
// mechanical backstop of disallowed tools, and the blocking spawn autopilot uses. The org
// module's session and worktree runners build on the same argv.

// The headless run's result. Injected in tests; the real one spawns claude.
export interface Session {
  code: number;
  cost_usd: number;
  is_error: boolean;
  text: string;
}

// Mechanical backstop: merging, force pushes and pushes to the base branch never run.
export const disallowed = (base: string): string[] => ["Bash(gh pr merge:*)", "Bash(git merge:*)", "Bash(git push --force:*)", "Bash(git push -f:*)", ...[base, "main", "master"].flatMap((b) => [`Bash(git push origin ${b}:*)`, `Bash(git push origin HEAD:${b}:*)`, `Bash(git push -u origin ${b}:*)`])];

// The prompt goes on stdin: a multi-line argument breaks the claude.cmd shim npm installs on Windows.
export function claudeArgv(sessionId: string, perItem: number, resume: boolean, base = "main", maxTurns = 0): string[] {
  return ["claude", "-p", resume ? "--resume" : "--session-id", sessionId, "--max-budget-usd", String(perItem), ...(maxTurns > 0 ? ["--max-turns", String(maxTurns)] : []), "--output-format", "json", "--disallowedTools", [...new Set(disallowed(base))].join(",")];
}

// Parses claude's JSON output: cost and error state; non-JSON output (an old CLI) counts
// as an error with the raw text.
export function parseSession(code: number, out: string, err = ""): Session {
  try {
    const j = JSON.parse(out) as { is_error?: boolean; result?: string; total_cost_usd?: number };
    return { code, cost_usd: j.total_cost_usd ?? 0, is_error: j.is_error === true, text: j.result ?? "" };
  } catch {
    return { code, cost_usd: 0, is_error: true, text: out + err };
  }
}

// The real claude, blocking until it ends.
export function spawnClaude(cwd: string): (argv: string[], prompt: string) => Session {
  return (argv, prompt) => {
    let p: ReturnType<typeof Bun.spawnSync>;
    try {
      p = Bun.spawnSync(argv, { cwd, stdin: Buffer.from(prompt), stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      return { code: 1, cost_usd: 0, is_error: true, text: `could not start claude: ${(e as Error).message}` };
    }
    return parseSession(p.exitCode ?? 1, p.stdout.toString(), p.stderr.toString());
  };
}
