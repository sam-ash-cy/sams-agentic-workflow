// `bun run test`: runs the suite as several `bun test` processes at once. Most of the time is
// spent waiting on git and bun child processes, which parallelise well, and every test already
// works in its own temp folders (setup.ts gives each process its own SAW_HOME).
//
//   bun run test                  all files, SAW_TEST_SHARDS processes (default: min(4, cpus))
//   bun run test cli/test/x.test.ts   only those files
//   bun run test:serial           one process, as before
//
// A passing shard prints one line. A failing shard prints its whole output, so the failure is
// not buried in the others' noise. SAW_TEST_VERBOSE=1 shows everything from every shard.

import { statSync } from "node:fs";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url)); // decodes %20 and non-ASCII, unlike .pathname

function allTestFiles(): string[] {
  const out: string[] = [];
  for (const f of new Bun.Glob("**/*.test.ts").scanSync({ cwd: root })) {
    const p = f.replace(/\\/g, "/");
    if (p.includes("node_modules/") || /^mods\/[^/]+\/tests\//.test(p)) continue;
    out.push(p);
  }
  return out.sort();
}

// Arguments that name a test file pick the files; everything else (-t name, --timeout 60000,
// --bail ...) goes to every shard unchanged.
const args = process.argv.slice(2);
const named = args.filter((a) => /.test.[cm]?[jt]sx?$/.test(a));
const passThrough = args.filter((a) => !named.includes(a));
// bunfig.toml cannot set the test timeout in bun 1.3.11, so it is passed here: 15s, not the 5s default.
const timeoutFlag = passThrough.some((a) => a === "--timeout" || a.startsWith("--timeout=")) ? [] : ["--timeout", "15000"];
const files = named.length ? named : allTestFiles();
const wanted = Number(process.env.SAW_TEST_SHARDS) || Math.min(4, Math.max(1, cpus().length));
const shardCount = Math.max(1, Math.min(wanted, files.length));

// Largest files first, each to the shard with the least work so far: file size is a fair
// stand-in for run time.
const size = (f: string): number => {
  try {
    return statSync(`${root}/${f}`).size;
  } catch {
    return 0;
  }
};
const shards: { files: string[]; load: number }[] = Array.from({ length: shardCount }, () => ({ files: [], load: 0 }));
for (const f of [...files].sort((a, b) => size(b) - size(a))) {
  const s = shards.reduce((a, b) => (b.load < a.load ? b : a));
  s.files.push(f);
  s.load += size(f);
}

const started = performance.now();
const verbose = process.env.SAW_TEST_VERBOSE === "1";

async function runShard(i: number, list: string[]): Promise<{ i: number; code: number; text: string; secs: number }> {
  const t = performance.now();
  const proc = Bun.spawn([process.execPath, "test", ...timeoutFlag, ...passThrough, ...list.map((f) => (f.startsWith("./") ? f : `./${f}`))], { cwd: root, env: process.env, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 10 * 60_000);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(timer);
  return { i, code, text: out + err, secs: (performance.now() - t) / 1000 };
}

const results = await Promise.all(shards.map((s, i) => runShard(i + 1, s.files)));

let failed = 0;
let tests = 0;
for (const r of results) {
  const n = Number(/Ran (\d+) tests/.exec(r.text)?.[1] ?? 0);
  tests += n;
  if (r.code !== 0 || verbose) {
    if (r.code !== 0) failed++;
    console.log(`\n===== shard ${r.i}/${results.length} ${r.code === 0 ? "passed" : `FAILED (exit ${r.code})`}: ${shards[r.i - 1]!.files.length} files =====`);
    console.log(r.text);
  } else {
    console.log(`shard ${r.i}/${results.length}: ${n} tests, ${shards[r.i - 1]!.files.length} files, ${r.secs.toFixed(1)}s`);
  }
}
const total = ((performance.now() - started) / 1000).toFixed(1);
console.log(`\n${failed ? `${failed} of ${results.length} shards FAILED` : "all shards passed"}: ${tests} tests, ${files.length} files, ${total}s`);
process.exit(failed ? 1 : 0);
