---
description: Chain agents through a multi-stage workflow with structured handoffs (feature | bugfix | refactor | security | custom).
argument-hint: "<feature|bugfix|refactor|security|custom agents...> <task>"
---

# /orchestrate

Workflows (first word of `$ARGUMENTS`; rest is the task):
- **feature**: planner → [user confirms] → test-guide → code-reviewer ∥ security-reviewer
- **bugfix**: explorer → test-guide → code-reviewer
- **refactor**: architect → refactor-cleaner → code-reviewer
- **security**: security-reviewer → code-reviewer
- **custom "<a,b,c>"**: the listed agents in order.

Rules:
- Between stages pass a HANDOFF block: context (what was done), findings, files modified, open questions, recommendation. Keep it under ~30 lines — next agent's brief, not a transcript.
- Stages marked ∥ run in parallel in one message. Writing agents never run in parallel on the same files.
- planner output ALWAYS stops for user confirmation before implementation stages.
- Agent model/effort per `.claude/agents-config.json`.

Finish with an ORCHESTRATION REPORT: per-stage one-liners, files changed, test status, verdict (SHIP / NEEDS WORK / BLOCKED).
