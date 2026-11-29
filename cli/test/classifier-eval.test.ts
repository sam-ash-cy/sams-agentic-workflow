// D33: a labelled prompt set for the rule classifier (cli/src/auto-route.ts). "none"
// prompts are questions, plan talk and conversation: they must never open a task.
// "task" prompts ask for a change. The set must pass before each beta.
import { expect, test } from "bun:test";
import { classify } from "../src/auto-route";

const NONE = [
  "what does tierFloor do?",
  "why is the gate blocking my stop?",
  "how does the router pick a tier?",
  "where is the review key read?",
  "when does the Stop hook fire?",
  "which reviewers run on a small diff?",
  "who wrote the branch module?",
  "explain the automation preset",
  "describe how signing works",
  "tell me about plan 00",
  "show me the failing tests",
  "is the guard broken?",
  "does saw push to main?",
  "are the hooks registered?",
  "can the gate be skipped?",
  "should we fix the guard first or the gate?",
  "thanks, looks good",
  "ok",
  "great work",
  "nice",
  "hmm, interesting",
  "what would it take to add a new playbook?",
  "how would you implement pagination here?",
  "what's the difference between assisted and auto?",
  "do you think we should rewrite the guard?",
  "could this break the v1 suite?",
  "any idea why the test hangs?",
  "summarise the audit",
  "walk me through the commit gate",
  "what changed since yesterday?",
];

const TASK = [
  "fix the typo in the README",
  "add a --json flag to saw doctor",
  "implement pagination for the events list",
  "fix the crash when the config file is empty",
  "rename the helper in utils.ts",
  "refactor the guard into smaller functions",
  "update the wording on the settings page",
  "remove the unused split helper",
  "write a test for the branch guard",
  "make the dashboard layout responsive",
  "can you fix the failing test in task.test.ts?",
  "please add a reviewer for data changes",
  "bump the version to 2.0.0-beta.1",
  "migrate the old keys to the new names",
  "integrate the slack webhook for alerts",
  "harden the hook input parsing",
  "scaffold the project with bun",
  "prototype a vector search over the docs",
  "audit the dependencies for licences",
  "delete the stale fixtures",
  "fix the login redirect loop",
  "add a migration that backfills the email column",
];

test("the eval set has at least 50 labelled prompts", () => {
  expect(NONE.length + TASK.length).toBeGreaterThanOrEqual(50);
});

test.each(NONE)("no task: %p", (prompt) => {
  expect(classify(prompt)).toBe("none");
});

test.each(TASK)("task: %p", (prompt) => {
  expect(classify(prompt)).not.toBe("none");
});
