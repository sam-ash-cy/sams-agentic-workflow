import { expect, test } from "bun:test";
import { commandTarget } from "../src/command-target";

const CWD = "C:/repo";

test("commandTarget: git -C and a leading cd name the repo the command acts on", () => {
  expect(commandTarget("git -C C:/other push", CWD)).toBe("C:/other");
  expect(commandTarget('git -C "sub dir" commit -m x', CWD)).toBe("C:/repo/sub dir");
  expect(commandTarget("cd /c/other && git push", CWD)).toBe("/c/other");
  expect(commandTarget("cd C:/other; gh pr create", CWD)).toBe("C:/other");
});

test("commandTarget: no target is the session's folder", () => {
  expect(commandTarget("git push", CWD)).toBe(CWD);
});

test("commandTarget: a shell variable stays on the session's folder (never looser)", () => {
  expect(commandTarget('git -C "$W" push', CWD)).toBe(CWD);
  expect(commandTarget("cd $W && git push", CWD)).toBe(CWD);
});
