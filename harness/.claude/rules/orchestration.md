# Agent Orchestration Rules

## When to delegate (Task tool with these subagents)
| Situation | Agent |
|---|---|
| **Any question, blocker or ambiguity you'd otherwise ask the user** | **arbiter** |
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
| Independent READ-ONLY parts worth parallel sessions (multi-subsystem audit, competing hypotheses, broad review) | devswarm `run_swarm`, max_agents ≤ 4 — if `/mcp` lists it (skill: devswarm) |

## Deciding is delegated (arbiter)
**Consult the `arbiter` before asking the user anything** — it rules under `.claude/harness/decision-doctrine.md` (security first, then long-term architecture) and escalates only that doctrine's §3 reserved categories. Mechanism, naming, placement, strictness, which implementation survives, and decisions you're merely unsure about are its call, not the user's. Uncertainty about a *security* consequence resolves to the restrictive option, not to an escalation. The same doctrine drives the sprint runner's decide pass, so both paths rule alike.

## Parallel vs sequential
- Independent reviews (code-review + security-review) → parallel, single message.
- Dependent stages (plan → implement → review) → sequential with structured handoffs: context, findings, files modified, open questions.
- Parallel agents that WRITE must not share files — split by area or use worktrees (the /sprint runner does this per item).

## Nested delegation (subagents of subagents)
- **Delegators** — planner, architect, arbiter, code-reviewer, security-reviewer carry the `Agent` tool and may spawn helpers (typically explorer-style recon or per-area sweeps). All other agents are **leaves** by design — don't add `Agent` to a mechanical agent; it burns tokens without improving output. Subagents run in the background and do NOT inherit `Agent` implicitly — it works only where listed in `tools:`.
- **Why nest**: to keep the specialist's context for its actual job (the plan, the ADR, the verdict) while recon dumps stay in the helper. Not to look thorough — one Grep beats one agent, always. Helpers are cheaper by design (explorer is pinned to sonnet) — an opus delegator spawning sonnet recon is the intended cost shape; nested `general-purpose` defeats it.
- **Design for 2 levels** (specialist → helper). Claude Code caps spawn depth and silently withholds `Agent` at the cap, so never make a plan that REQUIRES deeper nesting.
- **Brief/report discipline**: brief = task + scope (files/areas) + expected return shape; report = conclusions/findings with file:line, never transcripts. The spawning agent owns synthesis and the final verdict — helper output is input, not the deliverable.

## Model & effort economy
Per-agent model/effort comes from `.claude/agents-config.json` (repo-specific; applied via `node .claude/harness/lib/apply-agents-config.js`). Model policy: NEVER haiku — low/easy mechanical agents (explorer/build-fixer/refactor-cleaner/doc-updater) run sonnet; everything substantive runs opus, at medium effort for review/test agents (code-reviewer, test-guide, e2e-runner) and high for planner/architect/arbiter/security-reviewer. Don't spawn an agent for what one Grep answers.

## Delegation economy (subagents dominate token spend)
- **Never spawn `general-purpose` when a harness agent fits.** The built-in general-purpose/Explore agents inherit the full session model with a generic prompt; the harness agents above carry pinned models and tighter briefs. Broad search → explorer, not general-purpose. (The `post-task` hook nudges once per session when this happens.)
- Delegation is the exception, not the reflex: if you can answer with ≤3 targeted Reads/Greps, do it yourself. Spawn when the recon would flood your context or parallelism genuinely wins.
- Cap fan-out at 4 parallel agents; more queues anyway and multiplies cost, not speed. The cap includes devswarm workers (`max_agents ≤ 4`) — each is a full `claude` session.
- devswarm is analysis only: never its write tools (denied in settings.json), never the `fixer` or `monitor` roles, never for delivery — that is /sprint.
