// A PR into release/* or main that changes shipped code must bump the version: Claude Code
// caches an installed plugin by version, so code merged under the same version never
// reaches existing installs (#114 shipped that way). Checked for the root plugin and for
// each mod on its own. A docs-only change is exempt.
// CI: bun cli/src/version-bump.ts <base-ref>

import { spawnSync } from "node:child_process";

export const CODE_DIRS = ["cli/", "hooks/", "skills/", "agents/", "mods/", "packages/"];
const ROOT_MANIFEST = ".claude-plugin/plugin.json";

// Shipped code: anything under CODE_DIRS except Markdown that isn't a skill or an agent
// (a README beside the code is docs; a skill or agent file is what Claude loads).
export const isCode = (path: string): boolean =>
  CODE_DIRS.some((d) => path.startsWith(d)) && (!path.endsWith(".md") || /^(skills|agents)\/|^mods\/[^/]+\/(skills|agents|commands)\//.test(path));

// version(path, side): the "version" field of a manifest at the base or the head, undefined when absent.
export function bumpProblems(changed: string[], version: (path: string, side: "base" | "head") => string | undefined): string[] {
  const code = changed.filter(isCode);
  if (!code.length) return [];
  const problems: string[] = [];
  const same = (manifest: string): boolean => {
    const head = version(manifest, "head");
    return head !== undefined && head === version(manifest, "base");
  };
  if (same(ROOT_MANIFEST)) problems.push(`${ROOT_MANIFEST}: shipped code changed (${code.slice(0, 3).join(", ")}${code.length > 3 ? ", ..." : ""}) but the version is still ${version(ROOT_MANIFEST, "head")}. Bump it (saw release, or every manifest in lockstep).`);
  const mods = [...new Set(code.map((p) => /^mods\/([^/]+)\//.exec(p)?.[1]).filter((m): m is string => !!m))];
  for (const m of mods) {
    const manifest = `mods/${m}/.claude-plugin/plugin.json`;
    // A mod removed in this PR has nothing to bump.
    if (version(manifest, "head") !== undefined && same(manifest)) problems.push(`${manifest}: the ${m} mod changed but its version is still ${version(manifest, "head")}.`);
  }
  return problems;
}

function git(args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { encoding: "utf8", timeout: 30000 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base || base.startsWith("-")) {
    console.error("usage: bun cli/src/version-bump.ts <base-ref>");
    process.exit(2);
  }
  const diff = git(["diff", "--name-only", `${base}...HEAD`]);
  if (!diff.ok) {
    console.error(`version-bump: git diff ${base}...HEAD failed`);
    process.exit(2);
  }
  const read = (path: string, side: "base" | "head"): string | undefined => {
    const r = git(["show", `${side === "base" ? base : "HEAD"}:${path}`]);
    if (!r.ok) return undefined;
    try {
      const v = (JSON.parse(r.out) as { version?: unknown }).version;
      return typeof v === "string" ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const problems = bumpProblems(diff.out.split("\n").filter(Boolean), read);
  for (const p of problems) console.log(`::error::${p}`);
  if (!problems.length) console.log("version-bump: ok");
  process.exit(problems.length ? 1 : 0);
}
