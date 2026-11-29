// Checks run under sh everywhere. On Windows sh is often missing from PATH (PowerShell),
// but Git for Windows ships it: findSh locates it from git's exec path.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSh, shellFor } from "../src/run";

test("the check shell: sh when found; cmd only on Windows; plain sh elsewhere", () => {
  expect(shellFor("x", "/bin/sh", "darwin")).toEqual(["/bin/sh", "-c", "x"]);
  expect(shellFor("x", undefined, "win32")).toEqual(["cmd", "/c", "x"]);
  expect(shellFor("x", undefined, "darwin")).toEqual(["sh", "-c", "x"]);
  expect(shellFor("x", undefined, "linux")).toEqual(["sh", "-c", "x"]);
});

const none = () => null;

function gitRoot(sh: string): string {
  const root = mkdtempSync(join(tmpdir(), "saw-git-"));
  mkdirSync(join(root, "mingw64", "libexec", "git-core"), { recursive: true });
  mkdirSync(join(root, sh, ".."), { recursive: true });
  writeFileSync(join(root, sh), "");
  return root;
}

test("sh on PATH wins", () => {
  expect(findSh("win32", () => "C:/x/sh.exe", () => undefined)).toBe("C:/x/sh.exe");
  expect(findSh("darwin", () => "/bin/sh", () => undefined)).toBe("/bin/sh");
});

test("win32: Git for Windows' bin/sh.exe from git's exec path", () => {
  const root = gitRoot(join("bin", "sh.exe"));
  expect(findSh("win32", none, () => join(root, "mingw64", "libexec", "git-core"))).toBe(join(root, "bin", "sh.exe"));
});

test("win32: usr/bin/sh.exe when bin/ has none", () => {
  const root = gitRoot(join("usr", "bin", "sh.exe"));
  expect(findSh("win32", none, () => join(root, "mingw64", "libexec", "git-core"))).toBe(join(root, "usr", "bin", "sh.exe"));
});

test("no sh anywhere: undefined (and only win32 looks beside git)", () => {
  expect(findSh("win32", none, () => undefined)).toBeUndefined();
  const root = gitRoot(join("bin", "sh.exe"));
  expect(findSh("linux", none, () => join(root, "mingw64", "libexec", "git-core"))).toBeUndefined();
});

test("this machine resolves an sh when git is installed", () => {
  if (!Bun.which("git")) return;
  expect(findSh()).toBeTruthy();
});
