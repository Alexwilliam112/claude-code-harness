# Agent Orchestration Rules

## When to delegate (Task tool with these subagents)
| Situation | Agent |
|---|---|
| Multi-file feature request, unclear scope | planner (then wait for user confirm) |
| Structural/dependency/scalability decision | architect |
| "How does X work", broad search | explorer |
| Code just written or modified | code-reviewer |
| Touches auth/input/endpoints/money/secrets | security-reviewer |
| New behavior or bug fix | test-guide |
| Build/typecheck broken | build-fixer |
| User-facing flow needs e2e | e2e-runner |
| Dead code / duplication cleanup | refactor-cleaner |
| Docs drifted after changes | doc-updater |

## Parallel vs sequential
- Independent reviews (code-review + security-review) → parallel, single message.
- Dependent stages (plan → implement → review) → sequential with structured handoffs: context, findings, files modified, open questions.
- Parallel agents that WRITE must not share files — split by area or use worktrees (/sprint handles this).

## Model & effort economy
Per-agent model/effort comes from `.claude/agents-config.json` (repo-specific; applied via `node .claude/harness/lib/apply-agents-config.js`). Default stance: reasoning-heavy agents (planner/architect/security) high effort; mechanical agents (build-fixer/doc-updater/explorer) low. Don't spawn an agent for what one Grep answers.
