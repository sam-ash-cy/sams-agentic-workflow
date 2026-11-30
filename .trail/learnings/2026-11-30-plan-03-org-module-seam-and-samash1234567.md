---
title: "Plan 03: org module seam and dispatcher layout"
author: Samash1234567
date: 2026-11-30
branch: feat/v2-dispatcher-and-runners
cost: { minutes: 24, tokens: 297870 }
touches:
  - ".claude-plugin/marketplace.json"
  - ".claude-plugin/plugin.json"
  - cli/src/autopilot.ts
  - cli/src/defaults.ts
  - cli/src/events.ts
  - cli/src/guard.ts
  - cli/src/main.ts
  - cli/src/metrics.ts
  - cli/src/org/board.ts
  - cli/src/org/bus-commands.ts
---

Plan 03 dispatcher and runners live in packages/org/src (ADR 0005 / PR #99 layout), not cli/src/org. Core never imports packages/org: main.ts runs packages/org/src/cli.ts as a separate process for `saw org tick|run|stop|status`, with {config, cwd} as JSON on stdin. The org's only import seam into core is packages/org/src/core.ts; repoint it at cli/src/core-api.ts once PR #99 merges. Board, bus and the org kernel (plans 01-02) still live in cli/src/org until they move. The claude argv/spawn shared by autopilot and the runners is cli/src/headless.ts. settings.test.ts scans packages/org/src too, because [org] dispatcher and [runners] keys are read only there. Org tests need `--preload ./cli/test/setup.ts` (bun run test adds it); autopilot tests fail without it.
