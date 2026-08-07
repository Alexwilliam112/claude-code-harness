---
description: Create a phased implementation plan via the planner agent, then WAIT for user confirmation before any code is touched.
argument-hint: "<feature or change to plan>"
---

# /plan

1. Spawn the **planner** agent (Task tool) with `$ARGUMENTS` plus pointers to `.claude/ARCHITECTURE.md` and the detected profile. Effort/model per `.claude/agents-config.json`.
2. Present the returned plan to the user verbatim (trim only redundancy).
3. **STOP. Do not implement.** Wait for explicit confirmation ("yes"/"proceed"/modifications). On "modify: ..." — re-plan the deltas, don't start over.
4. After approval: offer `/tdd` for the implementation and record the approved plan in today's session file (`.claude/sessions/`).
