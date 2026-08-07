---
description: Eval-driven development — define machine-checkable success criteria before coding, check them during, report pass@k after.
argument-hint: "[define|check|report|list] [name]"
---

# /eval

Follow `.claude/skills/eval-harness/SKILL.md`. Files live in `.claude/evals/`.

- **define <name>**: interview the user for capability criteria (concrete, one behavior each) and regression criteria; write `<name>.md` in the skill's format with a grader per criterion (prefer code graders).
- **check <name>**: run every grader; log the attempt to `<name>.log`; show per-criterion PASS/FAIL and current pass@k.
- **report <name>**: full report — per-criterion outcomes with evidence, pass@k / pass^k vs targets, verdict SHIP / NEEDS WORK / BLOCKED.
- **list**: table of all eval definitions with passing-counts and status.

Rule: capability evals are defined BEFORE implementation starts. If asked to implement something non-trivial without evals, suggest `define` first.
