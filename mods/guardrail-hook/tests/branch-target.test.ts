import { expect, test } from "bun:test";
import { branchProblem, targetDir } from "../hooks/register";

const CWD = "C:/repo";

test("targetDir: git -C with a literal path, relative or absolute", () => {
  expect(targetDir("git -C C:/other commit -m x", CWD)).toBe("C:/other");
  expect(targetDir('git -C "sub dir" push', CWD)).toBe("C:/repo/sub dir");
  expect(targetDir("git commit -m x", CWD)).toBe(CWD);
});

test("targetDir: a leading cd moves the command to that repo", () => {
  expect(targetDir("cd C:/other && git commit -m x", CWD)).toBe("C:/other");
  expect(targetDir("cd /c/other; git push", CWD)).toBe("/c/other");
});

test("targetDir: a shell variable can't be resolved", () => {
  expect(targetDir('git -C "$W" commit -m x', CWD)).toBeUndefined();
  expect(targetDir("cd $W && git push", CWD)).toBeUndefined();
  expect(targetDir("git -C %W% push", CWD)).toBeUndefined();
});

test("branchProblem: convention, auto names, defaults", () => {
  expect(branchProblem("feat/v2-dispatcher-and-runners")).toBeNull();
  expect(branchProblem("release/v2.0.0")).toBeNull();
  expect(branchProblem("main")).toBeNull();
  expect(branchProblem("claude/nice-hodgkin-31b3aa")).toContain("auto-generated");
  expect(branchProblem("my_branch")).toContain("does not follow");
});
