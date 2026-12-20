---
name: backlog-spec
description: The backlog item spec format and Definition-of-Ready checklist. Single source of truth for /feature, /backlog, /sprint and the sprint runner.
---

# Backlog Spec Format

One file per item: `.claude/backlog/<id>-<slug>.md`. Spec files are the source of truth; `BACKLOG.md` is a generated index. IDs: zero-padded sequence (`001`, `002`, …).

**Filing**: an item at status `done` is moved to `.claude/backlog/completed/<id>-<slug>.md` by `regenIndex()`, and moved back to the root if it is ever reopened. This is filing only — the harness loads both directories, so a live item may depend on a completed one and dependency resolution is unaffected. Write NEW specs at the backlog root; never author one directly into `completed/`.

## Template
```markdown
---
id: 001
title: <short imperative title>
status: draft            # draft | ready | in-progress | needs-review | blocked | done
priority: 1              # 1 = highest
depends_on: []           # other ids, e.g. [001, 002]
size: S                  # S | M | L (L = consider splitting)
attempts: 0
pr_url: null
rigor_override: null     # optionally force lean|standard|full for this item
model_tier: null         # optional runner override, e.g. "opus high" | "sonnet low" | "opus max" (never haiku)
---

## Story
As a <role>, I want <capability>, so that <benefit>. (+ why now)

## Scope
- <what IS included>
### Out of scope
- <explicitly not this item>

## Acceptance criteria
- [ ] <concrete, machine-checkable behavior — eval-harness style>
- [ ] <one behavior per checkbox; "works" is not a criterion>

## Regression guard
- <what existing behavior must not break; suites/flows to re-run>

## Context pointers
- <file/dir to start from, prior art, related ADRs, external docs>

## Notes & decisions
<!-- humans and agents append here; sprint-review answers land here -->
```

## Definition of Ready (runner refuses items that fail this)
1. `status: ready` — set by the owner, /backlog groom, or the sprint runner ratifying a scoped draft that passes 2–5.
2. ≥1 checkbox acceptance criterion, each testable without interpretation.
3. Scope section present; out-of-scope stated for anything ambiguous.
4. Dependencies listed; size honest (split L items).
5. No open questions inside the spec — a spec with a "?" isn't ready; resolve or keep draft.

## Status flow
`draft` → (DoR met, ratified) → `ready` → sprint builder takes it → `in-progress` → gates green on its branch → `needs-review` → sprint runner merges into `dev`, gates green on the merged tree → `done` (merge commit recorded in `commit:`). A blocker → `blocked` + entry in `runs/<date>-DECISIONS.md` → the runner rules on it (back to `ready`, `attempts: 0`) or parks it for the owner (/sprint-review).

Work is never lost: every failed/interrupted attempt is WIP-committed to the item's branch (`harness/<id>`); the next attempt resumes from that branch tip instead of rebuilding.
