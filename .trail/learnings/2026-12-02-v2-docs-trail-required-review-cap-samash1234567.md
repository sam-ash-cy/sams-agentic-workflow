---
title: "v2 docs: Trail required, review cap hard stop, guard reads doc text"
author: Samash1234567
date: 2026-12-02
branch: docs/v2-docs-overhaul
cost: { minutes: 9, tokens: 184099 }
touches:
  - CHANGELOG.md
  - README.md
  - assets/banner.svg
  - assets/demo.svg
  - cli/src/main.ts
  - docs/COMMANDS.md
  - docs/FEATURES.md
  - docs/INSTALL.md
  - docs/STARTUP.md
  - docs/how-to/upgrade-v2.md
---

## Decided
- v2 docs: Trail is a prerequisite (README #trail anchor, INSTALL "Before you start"). features.trail is on under automation=auto when trail is on PATH (config.ts AUTOMATION_PRESET); trail.mode=hard comes from the preset, not from features.trail.
- verify.max_review_rounds is a hard stop (defaults.ts help text): guard denies relaunch and commit; owner reopens or waives in their own terminal. Docs must not say commit "asks" at the cap.

## Tried and ruled out
- Editing docs through bash heredocs: saw guard parses example commands inside the text (branch-creation examples, waive/reopen) and denies the call. Put scripts in a scratch file, or use the Edit tool.

## Watch out
- Any doc edit after reviews resets signed verdicts, and code_review hits the 2-round cap fast; finish all edits before launching reviewers.
