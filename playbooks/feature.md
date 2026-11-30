# Playbook: feature (also refactors)
**Enter when:** adding or changing behaviour in existing structure. `saw next` opens it from the next approved roadmap item, or `saw next --ticket <ref>` from a ticket.
**Gates:** the spec `docs/features/<slug>.md` is the done contract: acceptance criteria, files in scope, tests, docs to update, ADR needed?, risk flags. Fill in Files in scope before the first edit; a file outside it is a scope change to note. tdd. Reviewers check the diff against the contract. Refactors: behaviour unchanged, map callers/impact first, tests green before and after.
**Outputs:** code + tests; the spec's What it does section. A Verified `saw task end` marks the roadmap item done and the spec shipped.
**Done when:** the tier's checks pass, including code review and security review.
**Docs (when `features.docs_step` is on):** before the PR, update the docs with `engineering:documentation`, sorted into the Diátaxis split: `docs/tutorials/`, `docs/how-to/`, `docs/reference/`, `docs/explanation/`. Use `mattpocock-skills:writing-for-agents` for `AGENTS.md`, `CLAUDE.md` and skill files.
**Launch video (optional, when `features.brag` is on):** after the PR merges, offer a short launch video with the `brag` skill. Credit the music (CC BY 4.0, Sascha Ende) wherever it is published.
