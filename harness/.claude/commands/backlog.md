---
description: Manage the backlog queue — list items, groom drafts against Definition-of-Ready, reorder priorities, add quick items.
argument-hint: "[list|groom|order|add <title>]"
---

# /backlog

Specs in `.claude/backlog/*.md` are the source of truth (format: `.claude/skills/backlog-spec/SKILL.md`); BACKLOG.md is generated. Finished specs are filed under `.claude/backlog/completed/` — both directories are loaded, so a live item may depend on a completed one. After any change, regenerate: `node -e "require('$CLAUDE_PROJECT_DIR/.claude/harness/runner/lib/backlog.js').regenIndex()"` — which also files newly-`done` specs into `completed/` and restores any that were reopened.

- **list** (default): show the table — id, title, status, priority, deps, PR. Call out: blocked items awaiting decisions (point at `runs/*-DECISIONS.md`), drafts one step from ready.
- **groom**: for every `draft`, run the DoR checklist; list per item exactly what's missing (criteria not testable, no scope, open questions). Fix what you can (the arbiter settles open questions under the doctrine). Items that pass DoR may be flipped to `ready` with an actor-named commit; a /sprint scope ratifies passing drafts automatically.
- **order**: review priorities with the user; rewrite `priority:` frontmatter to match. Check dependency sanity (no cycles, no ready item depending on a draft).
- **add <title>**: fast-capture a stub spec (`status: draft`, story only) — full authoring later via /feature.
