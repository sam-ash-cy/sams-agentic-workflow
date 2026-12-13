// Owner addition to stage 1: a recursive delete is judged by its target (safety.rm_rf).
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { layerPaths, loosens, resolve } from "../src/config";
import { DEFAULTS } from "../src/defaults";
import { guardCommand } from "../src/guard";
import { rmGuard } from "../src/rm-guard";

const RM = "rm" + " -rf";
const g = (cwd: string, ...args: string[]): void => {
  spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, timeout: 15000 });
};

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "saw-rm-"));
  g(dir, "init", "-q", "-b", "feat/x");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "x\n");
  writeFileSync(join(dir, ".gitignore"), "dist/\n");
  g(dir, "add", ".");
  g(dir, "commit", "-q", "-m", "init");
  mkdirSync(join(dir, "dist"));
  mkdirSync(join(dir, "node_modules"));
  return dir;
}

const R = repo();
const cfg = (mode = "target") => ({ safety: { rm_rf: mode } });
const decide = (cmd: string, cwd = R, mode = "target"): string => rmGuard(cfg(mode), cmd, cwd, { ...process.env }, homedir())?.decision ?? "allow";

test("denied whatever the mode: roots, home, the repo, .git, the saw home, bare globs, variables, outside", () => {
  for (const t of ["/", "~", "$HOME", "..", ".", ".git", "*", ".*", "$X/", process.env.SAW_HOME!, join(homedir(), "Documents")]) {
    expect(decide(`${RM} ${t}`)).toBe("deny");
    expect(decide(`${RM} ${t}`, R, "ask")).toBe("deny");
  }
  if (process.platform === "win32") expect(decide(`${RM} C:\\`)).toBe("deny");
  expect(rmGuard(cfg(), `${RM} ..`, R)?.reason).toContain("safety.rm_rf");
});

test("targets fed by xargs or parallel deny; find judges its start paths (security review)", () => {
  expect(decide(`echo ~/Documents | xargs ${RM}`)).toBe("deny");
  expect(decide(`ls -d ~ | xargs ${RM} --`)).toBe("deny");
  expect(decide(`cat list | xargs -n 1 ${RM}`)).toBe("deny");
  expect(decide(`ls | parallel ${RM}`)).toBe("deny");
  expect(decide(`find ~ -exec ${RM} {} +`)).toBe("deny");
  expect(decide(`find ~ -maxdepth 1 -name x -exec ${RM} {} \\;`)).toBe("deny");
  expect(decide("find ~ -name x -delete")).toBe("deny");
  expect(decide(`find dist -name x -exec ${RM} {} +`)).toBe("allow");
  expect(decide("find src -name '*.map' -delete")).toBe("ask");
  expect(decide("find src -name x -print")).toBe("allow");
  expect(decide("ls | xargs grep x")).toBe("allow");
  const full = (cmd: string): string => guardCommand(DEFAULTS, cmd, R)?.decision ?? "allow";
  expect(full(`echo ~/Documents | xargs ${RM}`)).toBe("deny");
  expect(full(`find ~ -exec ${RM} {} +`)).toBe("deny");
});

test("a repo reached through a linked path (macOS /var -> /private/var) is still the repo", () => {
  const via = join(mkdtempSync(join(tmpdir(), "saw-rm-via-")), "link");
  symlinkSync(R, via, "junction");
  expect(decide(`${RM} src`, via)).toBe("ask");
  expect(decide(`${RM} .git`, via)).toBe("deny");
  expect(decide(`${RM} dist`, via)).toBe("allow");
});

test("allowed: untracked or gitignored paths, the temp dir, and the repo's own worktrees", () => {
  expect(decide(`${RM} node_modules`)).toBe("allow");
  expect(decide(`${RM} dist`)).toBe("allow");
  expect(decide(`${RM} dist/*`)).toBe("allow");
  expect(decide(`${RM} ${mkdtempSync(join(tmpdir(), "saw-rm-scratch-"))}`)).toBe("allow");
  const tree = join(mkdtempSync(join(tmpdir(), "saw-rm-wt-")), "wt");
  g(R, "worktree", "add", "-q", "-b", "feat/wt", tree);
  expect(decide(`${RM} ${tree}`)).toBe("allow");
});

test("asks: tracked folders inside the repo", () => {
  expect(decide(`${RM} src`)).toBe("ask");
  expect(rmGuard(cfg(), `${RM} src`, R)?.reason).toContain(join(R, "src"));
});

test("the PowerShell and cmd forms follow the same rules", () => {
  expect(decide("Remove-Item -Recurse -Force src")).toBe("ask");
  expect(decide("Remove-Item -Path dist -Recurse -Force -ErrorAction SilentlyContinue")).toBe("allow");
  expect(decide("Remove-Item -Recurse -Force ..")).toBe("deny");
  expect(decide("rd /s /q ..")).toBe("deny");
  expect(decide("rmdir /s node_modules")).toBe("allow");
  expect(decide('cmd /c "rd /s /q src"')).toBe("ask");
  expect(decide("Remove-Item node_modules")).toBe("allow"); // not recursive: not this guard's
});

test("chained commands follow cd, and quotes are read as the shell reads them", () => {
  expect(decide(`cd src; ${RM} ..`)).toBe("deny");
  expect(decide(`cd src && ${RM} ../node_modules`)).toBe("allow");
  expect(decide(`${RM} "node_modules"`)).toBe("allow");
  expect(decide(`${RM} 'src'`)).toBe("ask");
  expect(decide(`echo "${RM} /"`)).toBe("allow");
  expect(decide(`bash -c "${RM} /"`)).toBe("deny");
  expect(decide(`${RM} node_modules 2>&1 > out.log`)).toBe("allow");
  // A cd saw can't resolve: the folder is unknown, so an untracked-looking target asks.
  expect(decide(`cd $SOMEDIR && ${RM} node_modules`)).toBe("ask");
});

test("cd forms saw can't follow, subshells, missing paths and links never pass silently", () => {
  // Security review: these all deleted ~/Documents with no prompt.
  expect(decide(`cd; ${RM} Documents`)).not.toBe("allow");
  expect(decide(`cd - && ${RM} node_modules`)).toBe("ask");
  expect(decide(`popd && ${RM} node_modules`)).toBe("ask");
  expect(decide(`pushd; ${RM} node_modules`)).toBe("ask");
  expect(decide(`env -C ~ ${RM} node_modules`)).not.toBe("allow");
  expect(decide(`(cd .. && ${RM} build)`)).not.toBe("allow");
  expect(decide(`(cd src && ${RM} ../node_modules); ${RM} dist`)).toBe("ask");
  expect(decide(`${RM} no-such-folder`)).toBe("ask");
  expect(decide(`${RM} dist/never-built`)).toBe("allow"); // gitignored, so fine even if absent
  const outside = mkdtempSync(join(tmpdir(), "saw-rm-target-"));
  const link = spawnSync(process.platform === "win32" ? "cmd" : "ln", process.platform === "win32" ? ["/c", "mklink", "/J", join(R, "linked"), outside] : ["-s", outside, join(R, "linked")], { timeout: 15000 });
  if (link.status === 0) {
    expect(decide(`${RM} linked`)).toBe("ask");
    expect(decide("Remove-Item -Recurse -Force linked")).toBe("ask");
  }
});

test("Git Bash /tmp on Windows is the temp dir", () => {
  if (process.platform !== "win32") return;
  expect(decide(`${RM} /tmp/saw-rm-test-folder`)).toBe("allow");
});

test("ask and deny modes", () => {
  expect(decide(`${RM} node_modules`, R, "ask")).toBe("ask");
  expect(decide(`${RM} node_modules`, R, "deny")).toBe("deny");
  expect(rmGuard(cfg("deny"), `${RM} node_modules`, R)?.reason).toContain('safety.rm_rf = "deny"');
});

test("the default safety.deny entry no longer blocks a safe cleanup", () => {
  const config = { ...DEFAULTS, safety: { ...(DEFAULTS.safety as object), rm_rf: "target" } } as typeof DEFAULTS;
  expect(guardCommand(config, `${RM} node_modules`, R)).toBeUndefined();
  expect(guardCommand(config, `${RM} /`, R)?.decision).toBe("deny");
  expect(guardCommand(config, `${RM} src`, R)?.decision).toBe("ask");
});

test("a committed workflow.toml may only tighten safety.rm_rf", () => {
  expect(loosens("safety.rm_rf", "ask")).toBe(false);
  expect(loosens("safety.rm_rf", "deny")).toBe(false);
  const dir = mkdtempSync(join(tmpdir(), "saw-rm-cfg-"));
  writeFileSync(join(dir, "workflow.toml"), '[safety]\nrm_rf = "target"\n');
  const paths = { ...layerPaths(dir), global: join(dir, "g.toml") };
  writeFileSync(paths.global, '[safety]\nrm_rf = "deny"\n');
  expect((resolve(dir, {}, paths).config.safety as { rm_rf: string }).rm_rf).toBe("deny");
  writeFileSync(join(dir, "workflow.local.toml"), '[safety]\nrm_rf = "ask"\n');
  expect((resolve(dir, {}, paths).config.safety as { rm_rf: string }).rm_rf).toBe("ask");
});
