# ADR 0005: saw is the single-agent project lifecycle; the org is a separate opt-in module in the same repo

- Status: **accepted** (merged to `release/v2.0.0`). Implemented except one item: `saw-org` is still missing from `marketplace.json`. Plan 15 stage 1 fixes that, and this ADR then moves to **completed**.
- Date: 2026-11-30
- Related: [ADR 0001](0001-v2-org-kernel.md), [ADR 0002](0002-subagent-signed-reviews.md), [plan 01](../plans/v2/01-org-kernel.md), [plan 14](../plans/v2/14-efficiency-and-audit-fixes.md)

## Context

ADR 0001 put the org kernel (roles, teams, processes, identity in the guard) inside saw core, under `cli/src/org/`. Most users run one agent on one project and never turn `org.enabled` on, yet every guard call loaded the org code, the CLI help listed org commands as core ones, and any change to a core file the org used could break the org without a test noticing. The plan 14 audit found that this coupling costs core users load time and review effort for a feature they don't use.

This ADR narrows ADR 0001's placement. It does not change ADR 0001's model (roles only tighten the layers, an unknown role fails closed).

## Decision

- **saw core is the single-agent project lifecycle:** tasks, tiers, checks, signed reviews, the guard, handoff, settings and docs. It runs with no org code loaded.
- **The org is its own module in the same repo:** source in `packages/org/` (with its schemas and built-in templates), and its own plugin `plugins/saw-org` in the marketplace. It is versioned and released with saw; there is no separate release train.
- **Opt-in:** `saw org enable` / `saw org disable` write `org.enabled` (default `false`). `/workflow-setup` asks one question, "Run a team of agents? Default: no".
- **One-way dependency:** core never imports `packages/org` (static, dynamic or `require`). It runs the org's CLI (`packages/org/src/cli.ts`) as a separate process, with JSON on stdin, only when `org.enabled` is on. With the org off, core loads no org code and adds no org context; `saw role|team|process|org lint` say the module is off.
- **A stable core interface for the org:** the org's source imports core only through `cli/src/core-api.ts` (versioned by `CORE_API_VERSION`). The same surface is available as CLI plus JSON: `saw api task|checks|review|guard|handoff --json`.
- **The guard keeps the last word:** with `SAW_ROLE` set, core asks the org process for the role's verdict and autonomy grants, then applies only what tightens the layer config. A failed spawn, a malformed answer, or the org being off denies any tool that changes something.
- **Enforced by a test:** `cli/test/org-boundary.test.ts` fails if core imports from `packages/org`, or if the org's source imports core other than through `core-api.ts`.

## Consequences

- Positive: core users pay nothing for the org; the org can change without touching core; the boundary is a test, not a convention.
- Negative: a role check on a changing tool now costs a process spawn (tens of milliseconds). Reads still don't spawn.
- Negative: the business layer (`org.business`, `~/.saw/businesses/`) is still resolved in core's `config.ts`, and the `[org]` defaults still live in core's `defaults.ts`. Moving them is follow-up work (WP12.5 owns `defaults.ts`).
- Risk: the org drifts from core's API. Mitigation: `CORE_API_VERSION`, the boundary test, and the org's tests running in the same `bun run test`.
