# ADR 0002: reviews count only when a reviewer subagent signs them

- Status: **completed** (accepted by owner 2026-11-28; implemented on `release/v2.0.0` in `cli/src/signed-review.ts`, checked 2026-12-09). Locked: change it with a new ADR that amends or supersedes it.
- Amended by: [ADR 0006](0006-simplified-lifecycle.md) (owner overrides need a native permission prompt, and the prompt-text stop-reviews path is removed; model-driven `review.auto`; a batch integration review)
- Date: 2026-11-28
- Related: [ADR 0001](0001-v2-org-kernel.md), [plan 00](../plans/v2/00-automation-baseline.md)

## Context

In v1 a review passes when the working session runs `saw task record code_review pass`. Nothing proves a reviewer ran, and the six review agents are never started by saw. Claude Code can't force a subagent to start from a hook. It does give the SubagentStop hook the agent's type, its final message and its transcript path. Its Stop hook is overridden after 8 consecutive blocks.

## Decision

- Under `automation = "auto"`, a review check passes only when a SubagentStop hook records a verdict from the matching reviewer `agent_type`. The record holds the verdict JSON, the transcript path and the tree hash, and is signed with the review key. Records written by the main session are rejected.
- The commit and push guard, not the Stop hook, is what blocks unreviewed work. The Stop block's reason lists the reviewers to run.
- Reviewers are read-only: no write tools, and write-shaped Bash is denied for their `agent_type`. They are given the diff, the spec and the done contract, must run the relevant tests, and drop findings below 80 confidence.
- Plan-level review (`arch-reviewer`) and batch integration review are separate from per-unit reviews.

## Consequences

- Positive: a review is evidence, not a claim, and the 8-block Stop cap can't let unreviewed work ship.
- Negative: every unit costs at least two extra subagent runs. Reviewer count by diff size keeps this small.
- Risk: reviewers approve work they should flag. Mitigation: confidence thresholds, a verifier pass, and the rule that reviewers run the tests.
