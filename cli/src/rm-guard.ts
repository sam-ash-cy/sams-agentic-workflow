// safety.rm_rf: a recursive delete is judged by what it deletes, not by its spelling.
// "target" (the default): the saw home, the repo root or anything above it, .git, home,
// a drive root, a bare * or .*, an unresolvable variable and anything outside the repo
// are denied; a gitignored or untracked path in the repo, the temp dir (the session
// scratchpad lives there) and one of the repo's own worktrees go through; anything else
// in the repo (tracked files) asks. "ask": everything that isn't denied above asks.
// "deny": every recursive delete is denied (the v1 behaviour).
// Covers rm -rf in any flag order, Remove-Item -Recurse, rd /s and rmdir /s.

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import { git, type Git } from "./branch";
import type { Table } from "./defaults";

export const RM_RF_MODES = ["deny", "ask", "target"] as const;
type Verdict = { decision: "deny" | "ask"; reason: string } | undefined;

const WIN = process.platform === "win32";
const fold = (s: string): string => (WIN ? s.toLowerCase() : s);
const within = (dir: string, p: string): boolean => {
  const rel = relative(fold(dir), fold(p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// The line split into commands, quotes kept intact.
export function splitCommands(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
      out.push(cur);
      cur = "";
      if ((ch === "|" || ch === "&") && line[i + 1] === ch) i++;
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// Words of one command, quotes removed (a quoted word is marked, so "*" isn't a glob).
function words(cmd: string): { text: string; quoted: boolean }[] {
  const out: { text: string; quoted: boolean }[] = [];
  let cur = "";
  let quoted = false;
  let open = false;
  let quote: string | undefined;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = open = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (open) out.push({ text: cur, quoted });
      cur = "";
      quoted = open = false;
      continue;
    }
    cur += ch;
    open = true;
  }
  if (open) out.push({ text: cur, quoted });
  return out;
}

const REDIRECT = /^\d*(>>?|<|&>)/;

// A word back in command form, its quotes kept (so a quoted "*" stays data).
const quoteBack = (a: { text: string; quoted: boolean }): string => (a.quoted ? `'${a.text}'` : a.text);

// The targets of a recursive delete in one command, or undefined when it isn't one.
// blind: the targets come from input (xargs), so none can be judged.
function deleteTargets(cmd: string): { verb: string; targets: { text: string; quoted: boolean }[]; blind?: boolean } | undefined {
  // A wrapper (sudo, cmd /c "...", powershell -Command "...") is read through.
  const inner = /^(?:cmd(?:\.exe)?\s+\/[ck]\s+|(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-c(?:ommand)?\s+|(?:ba|z|da)?sh\s+(?:-\w+\s+)*-c\s+)(["']?)([\s\S]*)\1$/i.exec(cmd);
  if (inner) return splitCommands(inner[2]!).map(deleteTargets).find(Boolean);
  const all = words(cmd);
  // Redirections aren't targets: drop them, and the file word after a bare operator.
  const w = all.filter((x, i) => !REDIRECT.test(x.text) && !(i > 0 && /^\d*(>>?|<|&>)$/.test(all[i - 1]!.text)));
  while (w[0] && /^(sudo|command|builtin|exec|nohup|time|env)$/.test(w[0].text)) {
    const env = w.shift()!.text === "env";
    // env's own options (-C dir, -u name, -i) and NAME=value words come before the command.
    while (env && w[0] && !w[0].quoted && /^(-|[A-Za-z_]\w*=)/.test(w[0].text)) {
      const opt = w.shift()!.text;
      if (/^(-C|-u|--chdir|--unset)$/.test(opt)) w.shift();
    }
  }
  const verb = w[0]?.text.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "") ?? "";
  const args = w.slice(1);
  // xargs and parallel feed the delete its targets from input saw can't read: blind.
  if (/^(xargs|parallel)$/i.test(verb)) {
    let i = 0;
    while (args[i] && !args[i]!.quoted && /^-/.test(args[i]!.text)) i += /^-[IdLnPsaE]$|^--(?:replace|delimiter|max-args|max-procs|arg-file|eof)$/.test(args[i]!.text) ? 2 : 1;
    const inner = deleteTargets(args.slice(i).map(quoteBack).join(" "));
    return inner ? { verb: `${verb} ${inner.verb}`, targets: [], blind: true } : undefined;
  }
  // find -delete, or find -exec <recursive delete>: the start paths are what goes.
  if (/^find$/i.test(verb)) {
    const execs = args.flatMap((a, i) => (!a.quoted && /^-(exec|execdir|ok|okdir)$/.test(a.text) ? [i] : []));
    const deletes = args.some((a) => !a.quoted && a.text === "-delete") || execs.some((i) => {
      const end = args.findIndex((a, j) => j > i && /^(;|\\;|\+)$/.test(a.text));
      return !!deleteTargets(args.slice(i + 1, end < 0 ? undefined : end).map(quoteBack).join(" "));
    });
    if (!deletes) return undefined;
    const paths = args.slice(args.findIndex((a) => a.quoted || !/^-[HLP]$/.test(a.text)));
    const expr = paths.findIndex((a) => !a.quoted && /^[-(!]/.test(a.text));
    const start = expr < 0 ? paths : paths.slice(0, expr);
    return { verb: "find", targets: start.length ? start : [{ text: ".", quoted: false }] };
  }
  if (/^rm$/i.test(verb) && !WIN_PS_RM(args)) {
    const flags = args.filter((a) => !a.quoted && /^-/.test(a.text)).map((a) => a.text.replace(/--recursive/g, "-r").replace(/--force/g, "-f"));
    // Both -r and -f, in any order or spelling (rm -r alone prompts on protected files).
    if (!flags.some((f) => /^-[a-zA-Z]*[rR]/.test(f)) || !flags.some((f) => /^-[a-zA-Z]*f/.test(f))) return undefined;
    const rest = args.filter((a) => a.quoted || !/^-/.test(a.text));
    return { verb: "rm -rf", targets: rest };
  }
  if (/^(Remove-Item|ri|del|erase|rm|rmdir|rd)$/i.test(verb) && args.some((a) => !a.quoted && /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(a.text))) {
    const targets: { text: string; quoted: boolean }[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (!a.quoted && /^-(path|literalpath|lp|pspath)$/i.test(a.text)) continue;
      if (!a.quoted && /^-(erroraction|ea|warningaction|include|exclude|filter|stream|credential)$/i.test(a.text)) {
        i++;
        continue;
      }
      if (!a.quoted && /^-/.test(a.text)) continue;
      targets.push(...a.text.split(",").filter(Boolean).map((text) => ({ text, quoted: a.quoted })));
    }
    return { verb: "Remove-Item -Recurse", targets };
  }
  if (/^(rd|rmdir)$/i.test(verb) && args.some((a) => /^\/s$/i.test(a.text))) {
    return { verb: `${verb} /s`, targets: args.filter((a) => a.quoted || !/^\//.test(a.text)) };
  }
  return undefined;
}
// rm with -Recurse is PowerShell's alias for Remove-Item: read it that way.
const WIN_PS_RM = (args: { text: string; quoted: boolean }[]): boolean => args.some((a) => /^-rec/i.test(a.text));

interface Where {
  cwd: string;
  env: Record<string, string | undefined>;
  home: string;
  run: Git;
}

// A target with home and temp variables put in; undefined when a variable is left.
function expand(text: string, w: Where): string | undefined {
  const temp = w.env.TEMP ?? w.env.TMP ?? w.env.TMPDIR ?? tmpdir();
  let t = text
    .replace(/^~(?=$|[\\/])/, w.home)
    .replace(/\$\{?(?:env:)?(HOME|USERPROFILE)\}?|%(USERPROFILE|HOME)%/gi, w.home)
    .replace(/\$\{?(?:env:)?(TEMP|TMP|TMPDIR)\}?|%(TEMP|TMP)%/gi, temp);
  if (w.env.SAW_HOME) t = t.replace(/\$\{?(?:env:)?SAW_HOME\}?|%SAW_HOME%/gi, w.env.SAW_HOME);
  if (/[$%`]/.test(t)) return undefined;
  // Git Bash on Windows: /tmp is the user's temp dir, /c/... is C:\...
  if (WIN) t = t.replace(/^\/tmp(?=\/|$)/, temp.replace(/\\/g, "/")).replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:");
  return t;
}

const ALWAYS = "denied whatever safety.rm_rf says; run it yourself if you mean it";

// Where a path inside the repo really leads when it is, or sits under, a link out of
// the repo; undefined when it doesn't exist or stays inside.
function linkTarget(full: string, root: string): string | undefined {
  try {
    if (!existsSync(full)) return undefined;
    if (lstatSync(full).isSymbolicLink()) return realpathSync.native(full);
    const real = realpathSync.native(full);
    return within(realpathSync.native(root), real) ? undefined : real;
  } catch {
    return undefined;
  }
}

// git prints the root by its real path (macOS: /private/var/... for /var/...), while
// targets resolve from the cwd as spelled. Rebase the root onto the cwd's spelling so a
// path in the repo is never read as outside it (and then allowed as "in the temp dir").
function sameSpelling(root: string, cwd: string): string {
  try {
    const real = realpathSync.native(cwd);
    if (fold(real) === fold(cwd) || !within(root, real)) return root;
    return resolvePath(cwd, relative(real, root));
  } catch {
    return root;
  }
}

function judge(target: { text: string; quoted: boolean }, w: Where, root: string | undefined): { kind: "deny" | "ask" | "allow"; path: string; why: string } {
  const raw = target.text;
  if (!target.quoted && /^\.?\*$/.test(raw.replace(/^\.[\\/]/, ""))) return { kind: "deny", path: raw, why: `a bare ${raw} deletes everything here; ${ALWAYS}` };
  const t = expand(raw, w);
  if (t === undefined) return { kind: "deny", path: raw, why: `it holds a variable saw can't resolve; ${ALWAYS}` };
  const glob = !target.quoted && /[*?[]/.test(t);
  const full = resolvePath(w.cwd, glob ? t.replace(/[\\/]?[^\\/]*[*?[][\s\S]*$/, "") || "." : t);
  const sawHomes = [w.env.SAW_HOME, join(w.home, ".saw")].filter((d): d is string => !!d).map((d) => resolvePath(d));
  if (sawHomes.some((d) => within(d, full) || within(full, d))) return { kind: "deny", path: full, why: `the saw home holds the signing key; ${ALWAYS}` };
  if (within(full, w.home)) return { kind: "deny", path: full, why: `it is your home folder or above it; ${ALWAYS}` };
  if (fold(resolvePath(full, "..")) === fold(full)) return { kind: "deny", path: full, why: `it is a drive or filesystem root; ${ALWAYS}` };
  const top = root ?? resolvePath(w.cwd);
  // A glob in the repo root deletes only what it matches; anything above the root is out.
  const above = (d: string): boolean => within(full, d) && !(glob && fold(full) === fold(d));
  if (above(top) || above(resolvePath(w.cwd))) return { kind: "deny", path: full, why: `it is the repo root or above it; ${ALWAYS}` };
  if (root && within(join(root, ".git"), full)) return { kind: "deny", path: full, why: `it is the repo's .git; ${ALWAYS}` };
  if (within(top, full)) {
    if (!root) return { kind: "ask", path: full, why: "it is outside a git repo, so saw can't tell what is tracked" };
    // A link (symlink or junction) inside the repo can point anywhere: rm -rf link/ and
    // PowerShell 5.1's Remove-Item -Recurse follow it, so a link never passes silently.
    const real = linkTarget(full, root);
    if (real) return { kind: "ask", path: full, why: `it is or passes through a link to ${real}` };
    const rel = relative(root, full).replace(/\\/g, "/");
    // A glob deletes only some of what it names: judged by its folder, tracked files ask.
    const spec = glob ? relative(root, resolvePath(w.cwd, t)).replace(/\\/g, "/") : rel || ".";
    // A path that isn't there and isn't ignored is likely a wrong guess at the folder.
    if (!glob && !existsSync(full) && !w.run(["check-ignore", "-q", "--no-index", "--", spec], root).ok) return { kind: "ask", path: full, why: "it doesn't exist here, so the folder may not be the one saw thinks" };
    const tracked = w.run(["ls-files", "--", spec], root);
    if (tracked.ok && !tracked.out) return { kind: "allow", path: full, why: "untracked or gitignored" };
    return { kind: "ask", path: full, why: "it holds tracked files" };
  }
  const temps = [w.env.TEMP, w.env.TMP, w.env.TMPDIR, tmpdir(), WIN ? undefined : "/tmp"].filter((d): d is string => !!d).map((d) => resolvePath(d));
  if (temps.some((d) => within(d, full) && fold(d) !== fold(full))) return { kind: "allow", path: full, why: "in the temp dir" };
  if (root) {
    const list = w.run(["worktree", "list", "--porcelain"], root);
    const trees = list.ok ? list.out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => resolvePath(l.slice(9).trim())).slice(1) : [];
    if (trees.some((d) => fold(d) === fold(full))) return { kind: "allow", path: full, why: "one of the repo's worktrees" };
  }
  return { kind: "deny", path: full, why: `it is outside this repo; ${ALWAYS}` };
}

// The guard's answer for every recursive delete on the line, cd's followed.
export function rmGuard(config: Table, command: string, cwd = process.cwd(), env: Record<string, string | undefined> = process.env, home = homedir(), run: Git = git): Verdict {
  const mode = String(((config.safety ?? {}) as { rm_rf?: string }).rm_rf ?? "target");
  const w: Where = { cwd: resolvePath(cwd), env, home, run };
  let asks: string[] = [];
  // After a cd saw can't resolve, the real folder is unknown: nothing is allowed silently.
  let lost = false;
  for (const piece of splitCommands(command)) {
    // ( ... ) and { ...; } groups: read inside them, but a cd inside a subshell is undone
    // when it ends, so after a group the folder is unknown.
    const grouped = /^[({]|[)}]$/.test(piece);
    const cmd = piece.replace(/^[({]\s*/, "").replace(/\s*[)}]$/, "");
    if (/^(?:cd|chdir|sl|Set-Location)\s*$/i.test(cmd)) {
      w.cwd = resolvePath(w.home); // a bare cd goes home
      if (grouped) lost = true;
      continue;
    }
    const cd = /^(?:cd|chdir|pushd|Set-Location|sl|Push-Location)(?:\s+\/d)?(?:\s+-(?:Path|LiteralPath))?\s+(.+)$/i.exec(cmd);
    if (cd) {
      const arg = words(cd[1]!)[0]?.text ?? "";
      const to = arg === "-" ? undefined : expand(arg, w);
      if (to === undefined) lost = true;
      else w.cwd = resolvePath(w.cwd, to);
      if (grouped) lost = true;
      continue;
    }
    // popd, Pop-Location, a bare pushd (swaps the top two) and env -C/--chdir move to a folder saw doesn't track.
    if (/^(?:popd|Pop-Location)\b|^(?:pushd|Push-Location)\s*$/i.test(cmd) || /^env\b[^|;&]*\s(?:-C\s*\S|--chdir[=\s])/.test(cmd)) lost = true;
    const del = deleteTargets(cmd);
    if (!del) continue;
    if (del.blind) return { decision: "deny", reason: `safety.rm_rf: ${del.verb} takes its targets from input saw can't see, so it can't tell what goes. Name the folders on the command line instead (rm -rf <dir>)` };
    if (!del.targets.length) continue;
    const top = run(["rev-parse", "--show-toplevel"], w.cwd);
    const root = top.ok && top.out && !/^fatal/.test(top.out) ? sameSpelling(resolvePath(top.out.split("\n")[0]!.trim()), w.cwd) : undefined;
    for (const t of del.targets) {
      const j = judge(t, w, root);
      if (j.kind === "deny") return { decision: "deny", reason: `safety.rm_rf: ${del.verb} ${t.text} resolves to ${j.path}, and ${j.why}` };
      if (mode === "deny") return { decision: "deny", reason: `safety.rm_rf = "deny": ${del.verb} ${t.text} (${j.path}) is a recursive delete. override: safety.rm_rf = "target" or "ask" (~/.saw/config.toml or workflow.local.toml; a committed workflow.toml can only tighten it)` };
      if (j.kind === "ask" || mode === "ask") asks = [...asks, `${j.path} (${mode === "ask" && j.kind === "allow" ? 'safety.rm_rf = "ask"' : j.why})`];
      else if (lost) asks = [...asks, `${t.text} (after a cd saw can't resolve, so the folder is unknown)`];
    }
  }
  if (!asks.length) return undefined;
  return { decision: "ask", reason: `safety.rm_rf: this recursive delete removes ${asks.join(", ")}; approve it if that is what you mean` };
}

// True when a safety.deny entry is the rm -rf one this guard judges instead.
export const isRmRfEntry = (normalised: string): boolean => normalised === "rm -rf";
