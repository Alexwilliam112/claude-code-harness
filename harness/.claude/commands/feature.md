---
description: Define a backlog item — guided spec authoring with machine-checkable acceptance criteria and a Definition-of-Ready check.
argument-hint: "<feature name or one-line description>"
---

# /feature

Author one backlog spec per `.claude/skills/backlog-spec/SKILL.md` for: `$ARGUMENTS`.

1. **Pre-fill**: next free id (scan `.claude/backlog/`), slug from the name, context pointers from a quick codebase scan (relevant files, prior art, related specs), sensible priority (after existing).
2. **Interview** (batched, short): the story/why-now; what's explicitly OUT of scope; acceptance criteria (draft them yourself from the story, then confirm/edit with the user — each concrete and testable, eval-harness style); regression guard; dependencies on other items; size (recommend splitting L).
3. **Write** `.claude/backlog/<id>-<slug>.md` with `status: draft`.
4. **DoR check**: run through the skill's Definition of Ready. All green → leave it `draft` for the sprint scope to ratify, or flip it to `ready` now if the user asked for that. Gaps → list exactly what's missing.
5. Regenerate the index: `node -e "require('$CLAUDE_PROJECT_DIR/.claude/harness/runner/lib/backlog.js').regenIndex()"` — or update BACKLOG.md by hand if node is unavailable.

A spec containing open questions is not ready — resolve them now or leave it draft.
