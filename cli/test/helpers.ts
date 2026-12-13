// Shared test fixtures. Building a git repo costs six process spawns (slow on Windows and the
// CI runners), so each distinct repo is built once per test process and copied for every test.

import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Run git in `cwd`; on failure throw with the command, cwd, exit code, stdout and stderr. */
export function gitOk(cwd: string, ...args: string[]): string {
  let r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  // A spawn killed without an exit code (seen on loaded Windows runners) is retried once.
  if (r.exitCode === null) r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${r.exitCode})\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  return r.stdout.toString().trim();
}

const templates = new Map<string, string>();

/**
 * A fresh git repo (one commit, identity and signing set locally) holding `files`.
 * The first call for a given set of files builds a template; later calls copy it.
 */
export function committedRepo(prefix: string, files: Record<string, string>, branch?: string): string {
  const key = JSON.stringify([files, branch]);
  let template = templates.get(key);
  if (!template) {
    template = mkdtempSync(join(tmpdir(), "saw-template-"));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(template, name)), { recursive: true });
      writeFileSync(join(template, name), text);
    }
    gitOk(template, "init", "-q", ...(branch ? ["-b", branch] : []));
    gitOk(template, "config", "user.email", "t@example.com");
    gitOk(template, "config", "user.name", "t");
    gitOk(template, "config", "commit.gpgsign", "false");
    gitOk(template, "add", "-A");
    gitOk(template, "commit", "-q", "-m", "init");
    templates.set(key, template);
  }
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  cpSync(template, cwd, { recursive: true });
  return cwd;
}

// An owner override approved through saw guard's ask: the approved command carries the
// one-time secret the guard wrote into it, so a test runs the CLI with it in its env.
export function carryApproval(out: unknown): void {
  const command = (out as { updatedInput?: { command?: string } } | undefined)?.updatedInput?.command ?? "";
  const secret = /SAW_APPROVAL='?([0-9a-f]{64})/.exec(command)?.[1];
  if (secret) process.env.SAW_APPROVAL = secret;
}
