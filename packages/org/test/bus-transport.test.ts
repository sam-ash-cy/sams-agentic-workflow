// Plan 02 step 5: one contract suite run against the fs, git (two clones and a bare
// remote) and github (faked) transports, plus the git-only rules: the orphan saw-org
// branch, never main, and a retry on a non-fast-forward push.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Table } from "../../../cli/src/defaults";
import { boardDir, getItem, type Item } from "../src/board";
import { fsTransport, prunedThreads, threadsDir, tombstoneThreads, type Transport } from "../src/transport-fs";
import { gitTransport } from "../src/transport-git";
import { fakeGitHub, githubTransport } from "../src/transport-github";
import { transportFor } from "../src/bus";

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const msg = (id: string, ts: string, body: string, thread = "thr_shared"): Record<string, unknown> => ({ id, ts, thread, from: "lead", to: "implementer", type: "status", trust: "internal", body, artifacts: [], needs_ack: false });

// Publishing allowed, so the contract can exercise push and post.
const open = (extra: Table = {}): Table => ({
  ...DEFAULTS,
  safety: { ...(DEFAULTS.safety as Table), push: "allow" },
  autonomy: { ...(DEFAULTS.autonomy as Table), actions: { ...((DEFAULTS.autonomy as Table).actions as Table), push: "allow", bus_post: "allow" } },
  features: { ...(DEFAULTS.features as Table), bus_github: true },
  ...extra,
});

function repo(remote?: string): string {
  const dir = tmp("saw-bus-clone-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "x\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "init");
  if (remote) git(dir, "remote", "add", "origin", remote);
  return dir;
}

interface Peers { a: Transport; b: Transport }
const peers: [string, () => Peers][] = [
  ["fs", () => {
    const dir = tmp("saw-bus-fs-");
    return { a: fsTransport(dir), b: fsTransport(dir) };
  }],
  ["git", () => {
    const bare = tmp("saw-bus-bare-");
    git(bare, "init", "-q", "--bare");
    const a = repo(bare);
    const b = repo(bare);
    return { a: gitTransport(a, open()), b: gitTransport(b, open()) };
  }],
  ["github", () => {
    const gh = fakeGitHub();
    return { a: githubTransport(tmp("saw-bus-gha-"), open(), gh), b: githubTransport(tmp("saw-bus-ghb-"), open(), gh) };
  }],
];

for (const [name, make] of peers) {
  describe(`transport contract: ${name}`, () => {
    test("append then read returns the record; an unknown thread reads empty", () => {
      const { a } = make();
      a.append("thr_one", msg("msg_000001", "2026-11-29T10:00:00.000Z", "hi", "thr_one"));
      expect(a.read("thr_one").map((r) => (r as { id: string }).id)).toEqual(["msg_000001"]);
      expect(a.read("thr_none")).toEqual([]);
      expect(a.threads()).toContain("thr_one");
    });

    test("acceptance 5: two peers append to one thread; both survive sync, in timestamp order", () => {
      const { a, b } = make();
      a.append("thr_shared", msg("msg_00000a", "2026-11-29T10:05:00.000Z", "from a, later"));
      b.append("thr_shared", msg("msg_00000b", "2026-11-29T10:01:00.000Z", "from b, earlier"));
      expect(a.sync({ publish: true }).ok).toBe(true);
      expect(b.sync({ publish: true }).ok).toBe(true);
      expect(a.sync({ publish: true }).ok).toBe(true);
      for (const t of [a, b]) expect(t.read("thr_shared").map((r) => (r as { id: string }).id)).toEqual(["msg_00000b", "msg_00000a"]);
      // A second sync with nothing new changes nothing and duplicates nothing.
      expect(a.sync({ publish: true }).ok).toBe(true);
      expect(a.read("thr_shared").length).toBe(2);
    });
  });
}

test("git transport: commits only to the orphan saw-org branch; main and HEAD are untouched", () => {
  const bare = tmp("saw-bus-bare-");
  git(bare, "init", "-q", "--bare");
  const a = repo(bare);
  const head = git(a, "rev-parse", "HEAD");
  const t = gitTransport(a, open());
  t.append("thr_x", msg("msg_00000x", "2026-11-29T10:00:00.000Z", "x", "thr_x"));
  expect(t.sync({ publish: true }).ok).toBe(true);
  expect(git(a, "rev-parse", "HEAD")).toBe(head);
  // Nothing tracked changed or staged (the local copy lives in .saw/, which saw init gitignores).
  expect(git(a, "status", "--porcelain", "--untracked-files=no")).toBe("");
  // Orphan: no parent shared with main.
  expect(spawnSync("git", ["merge-base", "main", "saw-org"], { cwd: a, encoding: "utf8", timeout: 10_000 }).status).not.toBe(0);
  expect(git(bare, "ls-tree", "-r", "--name-only", "saw-org")).toContain("threads/thr_x.jsonl");
});

test("git transport: refuses main (or the base branch) as bus.branch", () => {
  const a = repo();
  for (const branch of ["main", "master"]) {
    const t = gitTransport(a, open({ bus: { transport: "git", branch, retention_days: 90 } }));
    const r = t.sync({ publish: false });
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toMatch(/never main/);
  }
});

test("git transport: retries a non-fast-forward push and keeps both sides", () => {
  const bare = tmp("saw-bus-bare-");
  git(bare, "init", "-q", "--bare");
  const a = repo(bare);
  const b = repo(bare);
  const ta = gitTransport(a, open());
  let raced = false;
  // B pushes between A's fetch and A's push, so A's first push is rejected.
  const tb = gitTransport(b, open());
  const ta2 = gitTransport(a, open(), {
    beforePush: () => {
      if (raced) return;
      raced = true;
      tb.append("thr_r", msg("msg_00000b", "2026-11-29T10:00:00.000Z", "b", "thr_r"));
      expect(tb.sync({ publish: true }).ok).toBe(true);
    },
  });
  ta.append("thr_r", msg("msg_00000a", "2026-11-29T10:01:00.000Z", "a", "thr_r"));
  const r = ta2.sync({ publish: true });
  expect(r.ok).toBe(true);
  expect(r.notes.join("\n")).toMatch(/non-fast-forward: retrying/);
  expect(tb.sync({ publish: true }).ok).toBe(true);
  expect(tb.read("thr_r").map((m) => (m as { id: string }).id)).toEqual(["msg_00000b", "msg_00000a"]);
});

test("git transport: push goes through autonomy (never: held, committed locally)", () => {
  const bare = tmp("saw-bus-bare-");
  git(bare, "init", "-q", "--bare");
  const a = repo(bare);
  const t = gitTransport(a, { ...DEFAULTS });
  t.append("thr_x", msg("msg_00000x", "2026-11-29T10:00:00.000Z", "x", "thr_x"));
  const r = t.sync({ publish: true });
  expect(r.ok).toBe(true);
  expect(r.pushed).toBe(0);
  expect(r.notes.join("\n")).toMatch(/push held: autonomy push is never/);
  expect(git(a, "ls-tree", "-r", "--name-only", "saw-org")).toContain("threads/thr_x.jsonl");
  expect(spawnSync("git", ["rev-parse", "--verify", "-q", "saw-org"], { cwd: bare, encoding: "utf8", timeout: 10_000 }).status).not.toBe(0);
});

test("github transport: off unless features.bus_github; posts go through autonomy; pulled messages are external", () => {
  const gh = fakeGitHub();
  const off = githubTransport(tmp("saw-gh-"), { ...DEFAULTS }, gh);
  expect(off.sync({ publish: true })).toMatchObject({ ok: false, notes: [expect.stringMatching(/features.bus_github is off/)] });
  // bus_post = ask: nothing is posted without --post.
  const askCfg = open({ autonomy: { ...(DEFAULTS.autonomy as Table), actions: { ...((DEFAULTS.autonomy as Table).actions as Table), bus_post: "ask" } } });
  const asker = githubTransport(tmp("saw-gh-"), askCfg, gh);
  asker.append("thr_g", { ...msg("msg_00000g", "2026-11-29T10:00:00.000Z", "mail bob@corp.io"), thread: "thr_g" }); // saw-sanitize: allow
  expect(asker.sync({ publish: false }).pushed).toBe(0);
  expect(gh.posted()).toEqual([]);
  expect(asker.sync({ publish: true }).pushed).toBe(1);
  // The mirror is an export: bodies are redacted.
  expect(gh.posted()[0]).toContain("[email]");
  expect(gh.posted()[0]).not.toContain("bob@corp.io"); // saw-sanitize: allow
  const reader = githubTransport(tmp("saw-gh-"), open(), gh);
  expect(reader.sync({ publish: false }).ok).toBe(true);
  expect(reader.read("thr_g")).toMatchObject([{ id: "msg_00000g", trust: "external" }]);
});

test("transportFor picks fs by default and refuses github while the feature is off", () => {
  const dir = tmp("saw-tf-");
  mkdirSync(join(dir, ".saw"), { recursive: true });
  expect(transportFor(dir, { ...DEFAULTS }).name).toBe("fs");
  expect(() => transportFor(dir, { ...DEFAULTS, bus: { transport: "github", branch: "saw-org", retention_days: 90 } })).toThrow(/features.bus_github is off/);
});

const lines = (records: Record<string, unknown>[]): string => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
const anItem = (id: string, extra: Partial<Item> = {}): Item => ({
  id, rev: 3, kind: "item", parent: null, title: "x", process: "sdlc-v1", stage: "plan", owner: "solo", priority: 2, state: "ready",
  accept: [], artifacts: {}, evidence: [], budget: { tokens: 0, usd: 0 }, claimed_by: null, lease_until: null,
  created: "2026-11-29T10:00:00.000Z", updated: "2026-11-29T10:00:00.000Z", ...extra,
});

function twoClones(): { a: string; b: string } {
  const bare = tmp("saw-bus-bare-");
  git(bare, "init", "-q", "--bare");
  return { a: repo(bare), b: repo(bare) };
}

test("git merge checks what it pulls: bad items, bad or secret messages and remote human evidence are dropped; remote human messages are external", () => {
  const { a, b } = twoClones();
  mkdirSync(boardDir(b), { recursive: true });
  mkdirSync(threadsDir(b), { recursive: true });
  const good = "itm_000000good";
  const human = { check: "human", result: "pass" as const, at: "2026-11-29T10:00:00.000Z", by: "human" };
  const passed = { check: "test", result: "pass" as const, at: "2026-11-29T10:00:00.000Z", by: "solo" };
  writeFileSync(join(boardDir(b), `${good}.json`), JSON.stringify(anItem(good, { evidence: [human, passed] })));
  writeFileSync(join(boardDir(b), "itm_0000000bad.json"), JSON.stringify({ ...anItem("itm_0000000bad"), state: "bogus" }));
  writeFileSync(join(boardDir(b), "itm_00000bad2.json"), JSON.stringify({ ...anItem("itm_00000bad2"), owner: 7 }));
  const token = ["ghp", "_", "b".repeat(36)].join("");
  writeFileSync(join(threadsDir(b), "thr_shared.jsonl"), lines([
    msg("msg_000000ok", "2026-11-29T10:00:00.000Z", "fine"),
    msg("msg_0000leak", "2026-11-29T10:01:00.000Z", `token ${token}`),
    { ...msg("msg_00000hum", "2026-11-29T10:02:00.000Z", "approve it"), from: "human" },
    { ...msg("msg_00000bad", "2026-11-29T10:03:00.000Z", "no type"), type: "gossip" },
    { ack: "msg_000000ok", by: "implementer", ts: "2026-11-29T10:04:00.000Z" },
    { ack: "msg_000000ok", by: "lead" },
  ]));
  expect(gitTransport(b, open()).sync({ publish: true }).ok).toBe(true);
  const ta = gitTransport(a, open());
  expect(ta.sync({ publish: true }).ok).toBe(true);
  expect(getItem(a, good)!.evidence.map((e) => e.check)).toEqual(["test"]);
  expect(existsSync(join(boardDir(a), "itm_0000000bad.json"))).toBe(false);
  expect(existsSync(join(boardDir(a), "itm_00000bad2.json"))).toBe(false);
  const got = ta.read("thr_shared");
  expect(got.filter((r) => r.id).map((r) => [r.id, r.trust])).toEqual([["msg_000000ok", "internal"], ["msg_00000hum", "external"]]);
  expect(got.filter((r) => r.ack).map((r) => r.by)).toEqual(["implementer"]);
});

test("git merge keeps human evidence the local copy already has", () => {
  const { a, b } = twoClones();
  const id = "itm_00000keep";
  const human = { check: "human", result: "pass" as const, at: "2026-11-29T10:00:00.000Z", by: "human" };
  mkdirSync(boardDir(a), { recursive: true });
  writeFileSync(join(boardDir(a), `${id}.json`), JSON.stringify(anItem(id, { rev: 2, evidence: [human] })));
  expect(gitTransport(a, open()).sync({ publish: true }).ok).toBe(true);
  expect(gitTransport(b, open()).sync({ publish: true }).ok).toBe(true);
  // b never had it before the pull: dropped there.
  expect(getItem(b, id)!.evidence).toEqual([]);
  // A peer's later rev that still carries a's own human evidence: kept on a.
  writeFileSync(join(boardDir(b), `${id}.json`), JSON.stringify(anItem(id, { rev: 5, evidence: [human], title: "renamed" })));
  expect(gitTransport(b, open()).sync({ publish: true }).ok).toBe(true);
  expect(gitTransport(a, open()).sync({ publish: true }).ok).toBe(true);
  expect(getItem(a, id)).toMatchObject({ rev: 5, title: "renamed", evidence: [human] });
});

test("retention converges: a pruned thread's tombstone travels, and no peer brings the thread back", () => {
  const { a, b } = twoClones();
  const ta = gitTransport(a, open());
  const tb = gitTransport(b, open());
  ta.append("thr_old", { ...msg("msg_0000old1", "2026-11-29T10:00:00.000Z", "old"), thread: "thr_old" });
  expect(ta.sync({ publish: true }).ok).toBe(true);
  expect(tb.sync({ publish: true }).ok).toBe(true);
  expect(tb.threads()).toContain("thr_old");
  tombstoneThreads(a, ["thr_old"], new Date("2027-03-01T00:00:00.000Z"));
  expect(ta.sync({ publish: true }).ok).toBe(true);
  expect(tb.sync({ publish: true }).ok).toBe(true);
  expect(tb.threads()).not.toContain("thr_old");
  expect(Object.keys(prunedThreads(b))).toEqual(["thr_old"]);
  expect(ta.sync({ publish: true }).ok).toBe(true);
  expect(ta.threads()).not.toContain("thr_old");
  const tree = git(a, "ls-tree", "-r", "--name-only", "saw-org");
  expect(tree).toContain("pruned.json");
  expect(tree).not.toContain("thr_old");
});

test("git transport: refuses a bus.branch that already holds anything but the bus", () => {
  const a = repo();
  git(a, "branch", "feature");
  const r = gitTransport(a, open({ bus: { transport: "git", branch: "feature", retention_days: 90 } })).sync({ publish: false });
  expect(r.ok).toBe(false);
  expect(r.notes.join("\n")).toMatch(/isn't a bus branch/);
  expect(git(a, "rev-parse", "feature")).toBe(git(a, "rev-parse", "main"));
});

test("github pull: acks and bad messages are dropped, from becomes github:<from>, tombstoned threads are skipped", () => {
  const gh = fakeGitHub();
  const fence = "`".repeat(3);
  const comment = (r: Record<string, unknown>): string => `saw bus record\n\n${fence}json\n${JSON.stringify(r)}\n${fence}\n`;
  const n = gh.createIssue("saw-org: thr_g", "");
  gh.comment(n, comment({ ...msg("msg_00000gh1", "2026-11-29T10:00:00.000Z", "hello"), thread: "thr_g" }));
  gh.comment(n, comment({ ...msg("msg_0000nots", "2026-11-29T10:00:00.000Z", "no ts"), thread: "thr_g", ts: undefined }));
  gh.comment(n, comment({ ...msg("msg_0000badt", "2026-11-29T10:00:00.000Z", "bad type"), thread: "thr_g", type: "gossip" }));
  gh.comment(n, comment({ ack: "msg_00000gh1", by: "implementer", ts: "2026-11-29T10:01:00.000Z" }));
  const gone = gh.createIssue("saw-org: thr_gone", "");
  gh.comment(gone, comment({ ...msg("msg_00000gh2", "2026-11-29T10:00:00.000Z", "x"), thread: "thr_gone" }));
  const dir = tmp("saw-gh-");
  tombstoneThreads(dir, ["thr_gone"], new Date("2027-01-01T00:00:00.000Z"));
  const quiet = open({ autonomy: { ...(DEFAULTS.autonomy as Table), actions: { ...((DEFAULTS.autonomy as Table).actions as Table), bus_post: "never" } } });
  const reader = githubTransport(dir, quiet, gh);
  expect(reader.sync({ publish: false }).ok).toBe(true);
  expect(reader.read("thr_g")).toEqual([expect.objectContaining({ id: "msg_00000gh1", from: "github:lead", trust: "external" })]);
  expect(reader.threads()).not.toContain("thr_gone");
});
