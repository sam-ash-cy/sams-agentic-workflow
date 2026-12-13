// Owner addition to stage 1: the signing-key guard covers the saw home by any spelling,
// and no longer fires on the project's own .saw folder or the key's bare name.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sawHomeAccess } from "../src/guard";
import { keyedDigest, sameDigest } from "../src/signing-key";

// Built from parts: an installed older guard denies any call that names the key path.
const KEY = "review" + "-key";
const DOT = ".s" + "aw";
const HOME = mkdtempSync(join(tmpdir(), "saw-hg-home-"));
const SAW = join(HOME, DOT);
const REPO = mkdtempSync(join(tmpdir(), "saw-hg-repo-"));
const env = { SAW_HOME: SAW };
const access = (tool: string, input: Record<string, unknown>, cwd = REPO): string | undefined => sawHomeAccess(input, tool, cwd, env, HOME);

test("false positives pass: the project's .saw folder and the key's bare name", () => {
  expect(access("Bash", { command: `ls ${DOT}/logs/*.log` })).toBeUndefined();
  expect(access("Bash", { command: `cat ${DOT}/batch/*.json` })).toBeUndefined();
  expect(access("Glob", { pattern: `${DOT}/logs/*.log` })).toBeUndefined();
  expect(access("Bash", { command: `git grep ${KEY}` })).toBeUndefined();
  expect(access("Bash", { command: `trail grep "${KEY}"` })).toBeUndefined();
  expect(access("Bash", { command: `git commit -m "narrow the ${KEY} guard"` })).toBeUndefined();
  expect(access("Bash", { command: `bun test cli/test/${KEY}-guard.test.ts` })).toBeUndefined();
  expect(access("Grep", { pattern: KEY, path: "cli/src" })).toBeUndefined();
  expect(access("Read", { file_path: `cli/src/${KEY}.ts` })).toBeUndefined();
});

test("Read, Grep and Glob of the key, a wildcard under the saw home, and cat of the key deny", () => {
  expect(access("Read", { file_path: join(SAW, KEY) })).toBe("deny");
  expect(access("Read", { file_path: `~/${DOT}/${KEY}` })).toBe("deny");
  expect(access("Grep", { pattern: "x", path: join(SAW, KEY) })).toBe("deny");
  expect(access("Grep", { pattern: "x", path: SAW })).toBe("deny");
  expect(access("Glob", { pattern: `${SAW.replace(/\\/g, "/")}/*` })).toBe("deny");
  expect(access("Glob", { pattern: "*", path: SAW })).toBe("deny");
  expect(access("Bash", { command: `cat ~/${DOT}/${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `cat $HOME/${DOT}/r*` })).toBe("deny");
  expect(access("Bash", { command: `cat $SAW_HOME/${KEY}` })).toBe("deny");
  expect(access("PowerShell", { command: `Get-Content $env:USERPROFILE\\${DOT}\\${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `type %USERPROFILE%\\${DOT}\\*` })).toBe("deny");
  expect(access("Bash", { command: `cat ${join(SAW, KEY)}` })).toBe("deny");
  expect(access("Bash", { command: `cat ${join(SAW, KEY).replace(/\\/g, "/")}` })).toBe("deny");
});

test("going into, listing or reading the saw home asks; Read of config.toml stays allowed", () => {
  expect(access("Bash", { command: `cd ~/${DOT}; ls` })).toBe("ask");
  expect(access("Bash", { command: `cd ~/${DOT}; cat r*` })).toBe("deny");
  expect(access("Bash", { command: "ls $SAW_HOME" })).toBe("ask");
  expect(access("PowerShell", { command: `Get-ChildItem ~\\${DOT}` })).toBe("ask");
  expect(access("Bash", { command: `cat ~/${DOT}/config.toml` })).toBe("ask");
  expect(access("Read", { file_path: join(SAW, "config.toml") })).toBeUndefined();
  // A shell already inside the saw home: the bare name is the key's path.
  mkdirSync(SAW, { recursive: true });
  expect(access("Bash", { command: `cat ${KEY}` }, SAW)).toBe("deny");
});

test("a cd inside the command or inline code can't reach the key (security review)", () => {
  expect(access("Bash", { command: `cd ~ && cat ${DOT}/${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `cd ~; cat ${DOT}/${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `cd $HOME && xxd ${DOT}/${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `cd ~ && cat ${DOT}/*` })).toBe("deny");
  expect(access("Bash", { command: `cd ~ && cat ${DOT}/config.toml` })).toBe("ask");
  expect(access("PowerShell", { command: `Set-Location $env:USERPROFILE; Get-Content ${DOT}\\${KEY}` })).toBe("deny");
  expect(access("Bash", { command: `bun -e "console.log(require('fs').readFileSync(require('os').homedir()+'/${DOT}/${KEY}','utf8'))"` })).toBe("deny");
  expect(access("Bash", { command: `python -c "print(open(__import__('os').path.expanduser('~/${DOT}/${KEY}')).read())"` })).toBe("deny");
  expect(access("Bash", { command: `sh -c 'cat ${DOT}/${KEY}'` })).toBe("deny");
  // Still fine: the project's .saw after a cd into the repo, and naming the key in a search.
  expect(access("Bash", { command: `cd ${REPO.replace(/\\/g, "/")} && ls ${DOT}/logs` })).toBeUndefined();
  expect(access("Bash", { command: `cd cli && git grep ${KEY}` })).toBeUndefined();
});

test("the hooks sign and verify in-process, never through a tool call the guard sees", () => {
  const before = process.env.SAW_HOME;
  process.env.SAW_HOME = mkdtempSync(join(tmpdir(), "saw-hg-sign-"));
  try {
    const sig = keyedDigest("verdict: pass", true);
    expect(sig).toBeDefined();
    expect(sameDigest(sig, keyedDigest("verdict: pass", false))).toBe(true);
    expect(sameDigest(sig, keyedDigest("verdict: fail", false))).toBe(false);
    // The same key, named in a tool call, is denied: only the agent's calls go through the guard.
    expect(sawHomeAccess({ file_path: join(process.env.SAW_HOME, KEY) }, "Read")).toBe("deny");
  } finally {
    if (before === undefined) delete process.env.SAW_HOME;
    else process.env.SAW_HOME = before;
  }
});

test("hooks.json runs each hook as its own process: none is routed through saw guard", async () => {
  const hooks = JSON.parse(await Bun.file(join(import.meta.dir, "..", "..", "hooks", "hooks.json")).text()) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
  for (const [event, entries] of Object.entries(hooks.hooks)) {
    for (const e of entries) for (const h of e.hooks) if (event !== "PreToolUse") expect(h.command).not.toMatch(/\bguard\b/);
  }
});
