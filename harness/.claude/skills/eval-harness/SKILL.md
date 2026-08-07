---
name: eval-harness
description: Eval-driven development — define machine-checkable success criteria BEFORE implementing, run them during, report pass@k after. Powers /eval and backlog completion contracts.
---

# Eval Harness

Evals are the unit tests of agent-driven development: written before code, versioned with it, run until green.

## Two kinds
- **Capability evals** — new things that must work. Checkbox criteria, each independently verifiable.
- **Regression evals** — existing behavior that must not break. Usually "this suite/flow still passes".

## Definition file — `.claude/evals/<name>.md`
```markdown
## EVAL: <name>
Created: <date>

### Capability
- [ ] <criterion — concrete, testable, one behavior>

### Regression
- [ ] <suite/flow> still passes

### Graders
<per criterion: code | model | human>

### Targets
capability pass@3 >= 90% · regression pass^3 = 100%
```

## Graders (prefer top)
1. **Code** — deterministic command/assertion (`grep`, test run, HTTP probe). Use whenever possible.
2. **Model** — judge prompt scoring open-ended output 1-5 with reasoning; use for "is the summary good"-type criteria.
3. **Human** — flag for user review; mandatory for security-sensitive criteria.

## Metrics
- `pass@k` — succeeded within k attempts (capability target: pass@3 ≥ 90%).
- `pass^k` — k consecutive successes (regression + critical paths: pass^3 = 100%).

## Cycle
define (before coding) → implement → `check` (run each grader, log to `.claude/evals/<name>.log`) → iterate → `report` (per-criterion PASS/FAIL + metrics + SHIP / NEEDS WORK / BLOCKED).

Keep evals fast (slow evals stop being run) and version them with the code. Backlog specs (/feature) embed acceptance criteria in exactly this format — the runner treats them as the completion contract.
