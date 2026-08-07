---
name: strategic-compact
description: When and how to compact context deliberately at phase boundaries instead of letting auto-compaction fire mid-task.
---

# Strategic Compact

Auto-compaction fires at arbitrary fill levels — often mid-task, losing working state. Compact deliberately at boundaries instead.

## Good compaction points
- Exploration/planning settled → compact before implementation (keep: the plan, decisions, file list).
- Milestone/backlog item finished → compact before the next.
- Long debugging resolved → compact away the dead-end trails, keep root cause + fix.
- Switching to an unrelated task.

## Bad compaction points
Mid-multi-file-change · mid-debugging with hypotheses open · anything with un-persisted state.

## Before compacting, persist
Update `.claude/sessions/<date>-session.md` (or /checkpoint): what's done, in-progress, key decisions, files in flight, next steps. The PreCompact hook stamps the event; the content is on you.

## Signal
The post-edit hook counts edits and suggests at ~50 (then every 25). It tells you WHEN a checkpoint is near; only you know IF you're at a boundary. Suggest `/compact` to the user — never treat the counter as an order.
