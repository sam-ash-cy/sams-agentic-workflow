---
status: spec   # spec | building | shipped
date: YYYY-MM-DD
tags: [feature]
source: ""     # roadmap:<slug> or a ticket link
tier: standard
decisions: []   # [[decisions/NNNN-…]]
---
# Feature name

<!-- saw next writes this file from a roadmap item or a ticket. Reviewers check the diff
     against the done contract below; a file outside "Files in scope" is a scope change. -->

## Done contract

### Acceptance criteria
- [ ] <a check a person or a test can do>

### Files in scope
- <list the files before the first edit>

### Tests
- one failing test per acceptance criterion, written first

### Docs to update
- docs/features/<slug>.md: fill in What it does, set status: shipped
- docs/reference/ if a command, setting or API changes

### ADR needed?
no, unless it adds a dependency, changes a schema or public API, or makes a hard-to-reverse choice

### Risk flags
- none found

## What it does

<When it ships: what it does for the user, how to use it, its settings and its limits.>
