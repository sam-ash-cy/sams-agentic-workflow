// Compaction keeps the task (plan 00 step 9). PreCompact prints what the summary
// must keep: the open task, where it is, and the open review findings. The task
// lives in .saw/task.json, so SessionStart with source "compact" rebuilds the same
// lines from it and puts them back in context.
import type { Table } from "./defaults";
import { latestPlan } from "./resume";
import { reviewersToRun, signedReviews } from "./signed-review";
import { currentTask, taskStatus } from "./task";

function stateLines(cwd: string, config: Table): string[] | undefined {
  const task = currentTask(cwd);
  if (!task) return undefined;
  const lines = [`task: ${task.tier} / ${task.playbook}${task.phase ? ` · phase: ${task.phase}` : ""} (started ${task.started.slice(0, 16).replace("T", " ")})`];
  const plan = latestPlan(cwd);
  if (plan) lines.push(`plan: ${plan}`);
  let status: ReturnType<typeof taskStatus> | undefined;
  try {
    status = taskStatus(cwd, config, task);
  } catch {
    // A broken check log mustn't break compaction.
  }
  if (status) {
    lines.push(`status: ${status.label}`);
    if (status.passed.length) lines.push(`passed: ${status.passed.join(", ")}`);
    if (status.failed.length) lines.push(`failing: ${status.failed.join(", ")}`);
    if (status.missing.length) lines.push(`still to run: ${status.missing.join(", ")}`);
    const reviewers = reviewersToRun(status);
    if (reviewers.length) lines.push(`reviewers to call: ${reviewers.join(", ")}`);
  }
  // The latest signed verdict per check; only a fail has open findings.
  const latest = new Map(signedReviews(cwd, task).map((r) => [r.check, r]));
  for (const r of latest.values()) {
    if (r.verdict !== "fail") continue;
    for (const f of r.findings) {
      // Reviewer text is data: one bounded line per field, quoted.
      const flat = (s: string, max: number): string => s.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, max);
      lines.push(`open finding (${flat(r.agent_type, 60)}, ${flat(f.severity, 12)}): ${flat(f.file ?? "?", 200)}${Number.isInteger(f.line) ? `:${f.line}` : ""}${f.evidence ? ` "${flat(f.evidence, 200)}"` : ""}`);
    }
    if (!r.findings.length) lines.push(`open finding (${r.agent_type}): failed with no findings listed`);
  }
  return lines;
}

// PreCompact: the instructions for the summary, or undefined with no task open.
export function compactKeep(cwd: string, config: Table): string | undefined {
  const lines = stateLines(cwd, config);
  if (!lines) return undefined;
  return ["saw: the summary must keep this saw task state word for word:", ...lines.map((l) => `- ${l}`)].join("\n");
}

// SessionStart after a compact: the task state, back in context. Other sources keep
// their own context (resume) or get the resume card hint (startup, clear).
export function compactRestore(cwd: string, config: Table, source?: string): string | undefined {
  if (source !== "compact") return undefined;
  const lines = stateLines(cwd, config);
  if (!lines) return undefined;
  return ["saw: the context was compacted; this saw task is still open:", ...lines.map((l) => `- ${l}`), "Carry on with it, and run `saw task status` before reporting."].join("\n");
}
