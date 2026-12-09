# ADR 0003: the git bus transport uses an orphan `saw-org` branch in the same repo

- Status: **completed** (accepted by owner 2026-11-29; implemented on `release/v2.0.0` in `packages/org/src/transport-git.ts`, checked 2026-12-09). Locked: change it with a new ADR that amends or supersedes it.
- Date: 2026-11-29
- Related: [ADR 0001](0001-v2-org-kernel.md), [plan 02](../plans/v2/02-bus-and-board.md)

## Context

The bus and board ([plan 02](../plans/v2/02-bus-and-board.md)) live in `.saw/org/`, which is gitignored. Cloud runners and a second machine need the same threads and items, with no server to run. The candidates were a separate repository, a branch in the project's own repository, or GitHub issues. A separate repository needs its own access set up for every project and runner. GitHub issues need network and a token for every append, and anyone who can comment can write into them. A branch that shares history with `main` would put bus commits into the project's history and its PRs.

## Decision

- The `git` transport commits `.saw/org/board/` and `.saw/org/threads/` to an orphan branch, `bus.branch` (default `saw-org`), in the project's own repository, and syncs it with `origin`.
- It is never `main`: `main`, `master`, the base branch and the checked-out branch are refused as `bus.branch`. So is any branch whose tip, local or on `origin`, holds anything at its root besides `board/`, `threads/` and `pruned.json`: a typo can't graft bus commits onto a real branch.
- A peer is a writer to the repository, not a trusted one. Merge checks everything it pulls: an item must pass every field check, or it is dropped; a message must be well formed, on its thread and free of secret patterns, and an ack well formed, or it is dropped. A pulled message `from: human` is `trust: external`, since a peer can't speak for the owner. Human gate evidence that this copy didn't already hold is dropped, so the owner records a human gate on the machine that moves the item.
- Retention writes a tombstone (`pruned.json`: thread -> when it was pruned) next to `board/` and `threads/`. Tombstones merge as a union, and a tombstoned thread is never merged back or published again, so every peer ends with the same set of threads.
- Sync uses plumbing only (`fetch`, `hash-object`, `mktree`, `commit-tree`, `update-ref`, `push`). It never touches the checkout, `HEAD` or the index.
- Threads merge as a union of records, read back in timestamp order. Items merge by the higher `rev`. A rejected (non-fast-forward) push fetches, merges and tries again, up to three times.
- Pushing goes through autonomy: the stricter of `safety.push` and `autonomy.actions.push`. Both default to `never`, so sync commits locally and holds the push until the owner allows it. saw guard treats `saw bus sync --push` as a push.
- The `github` transport is a mirror only, behind `features.bus_github` (off by default). Anything read back from it is `trust: external`, its sender becomes `github:<from>`, and acks read back are dropped: anyone who can comment on the issue could have written them.

## Consequences

- Positive: no new service or credential. The bus travels with the repository and its existing access, and `main` and its PRs never see a bus commit.
- Negative: everyone with read access to the repository can read the bus. Message bodies are scanned for secrets before they are written, but they are not encrypted.
- Negative: `check:<name>` and `review:<role>` evidence is still self-asserted by whoever records it (a `review:<role>` gate counts only that role's evidence, but nothing checks the role's claim against `saw run` results). A peer with write access can forge it.
- Risk: the branch grows without bound. Mitigation: `bus.retention_days` (90) prunes threads of done items on every sync. Old commits still hold them until the branch is rewritten, which is left to the owner.
