# Context Economy Rules

- **~150k context is the cost cliff**: past it, every request is expensive even fully cached. Treat it as a soft ceiling — /compact at the next phase boundary, and /clear (not /compact) when switching to an unrelated task; a compacted summary of the old task is still paid-for baggage.
- **MCP discipline**: keep enabled MCP servers under ~10 per project and active tools under ~80 — an over-tooled session shrinks usable context substantially. Disable unused servers per-project.
- **Compact at phase boundaries, not mid-task**: after exploration/planning is settled, after a milestone, before switching to an unrelated task. The post-edit hook counts edits and suggests when; you decide if. Never compact in the middle of a multi-file change.
- **Don't start big work near the context ceiling**: large refactors/multi-file features deserve a fresh or freshly-compacted session; save state first (session file / /checkpoint).
- **Session continuity**: hooks persist state to `.claude/sessions/<date>-session.md` and announce it on start. When resuming, read it before re-exploring — don't re-derive what's recorded.
- **Graph before grep**: when `graphify-out/graph.json` exists, structural questions (what connects X to Y, who calls Z, what is in this subsystem) go to `graphify query|path|explain` first; then read only the files it names. Build/refresh with /graph build (code-only, local). Skill: codebase-graph.
- **Read selectively**: prefer targeted reads (specific line ranges, grep-first) over whole-file dumps; delegate broad sweeps to the explorer agent and keep only conclusions in context.
