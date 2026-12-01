---
title: "plan 02 bus and board: design decisions"
author: Samash1234567
date: 2026-11-29
branch: feat/v2-bus-and-board
cost: { minutes: 1, tokens: 1551 }
touches:
  - ".claude-plugin/marketplace.json"
  - ".claude-plugin/plugin.json"
  - cli/src/defaults.ts
  - cli/src/events.ts
  - cli/src/guard.ts
  - cli/src/main.ts
  - cli/src/metrics.ts
  - cli/src/org/schemas.ts
  - cli/src/sanitize.ts
  - docs/COMMANDS.md
---

## Decided
- Board items: one JSON file each in .saw/org/board/, every write is CAS on rev under an O_EXCL `<file>.lock` (stale after 10s), temp-file + rename with EPERM/EBUSY retry (Windows). Exactly-one-winner claims rely on the read-check-write all happening inside the lock.
- Gate semantics: leaving stage S needs S's gate evidence (check:<n> -> evidence "<n>", review:<role>/human as-is); entering T needs T.requires artifacts. `move --state done` only from the last stage.
- All transports keep the working copy in .saw/org/ (fs); git/github only differ in sync(). git uses plumbing only (hash-object/mktree/commit-tree/update-ref/push), never HEAD/index.
- Guard maps `saw bus sync --push` to a bus_push action (stricter of safety.push and autonomy.actions.push), and `--post` to autonomy.actions.bus_post. bus_push is deliberately not "push" so verify.mode hard doesn't hold bus syncs.
- Secret patterns for message bodies are the sanitize.ts SECRETS list (the guard's own SECRETS regex only matches dotenv file names).
## Watch out
- Ids sort by time + per-process sequence; tests inject the same `now`, so the sequence keeps order.
- Owner-only checks (human evidence, --from human) read CLAUDECODE and stdin.isTTY: tests set CLAUDECODE=1 to be deterministic.
