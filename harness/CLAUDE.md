# Project Harness

This repo runs the universal Claude Code harness: stack-agnostic, enterprise-grade, scaled to fit by this repo's manifest. Detect, never assume.

## How this repo is configured
- **Detected profile** — `.claude/project-profile.json` (auto; refresh via /profile). Canonical build/test/lint/format/typecheck/dev commands live there. NEVER hardcode a toolchain command that the profile provides.
- **Manifest** — `.claude/ARCHITECTURE.md`: project type, stack, architecture, and the **rigor tier** (lean | standard | full) that scales testing/style/verification requirements. Missing manifest → suggest /init-harness, act at `standard`.
- **Agent tuning** — `.claude/agents-config.json` (per-agent model/effort; applied via `node .claude/harness/lib/apply-agents-config.js`).

## Branching SOP — read before any git operation
**The default branch is untouchable.** `dev` is the integration branch; work happens on feature branches cut from `dev`, which reach it by PR or — in a /sprint — by the runner's `--no-ff` merge after gates pass on the merged tree, then `git push origin dev`. `dev` reaches the default branch only by a PR a human merges. Full rules: `.claude/rules/git.md`.

## Rules (always in effect)
@.claude/rules/core.md
@.claude/rules/testing.md
@.claude/rules/style.md
@.claude/rules/git.md
@.claude/rules/orchestration.md
@.claude/rules/context.md

## Workflow quick map
- New feature: /plan → confirm → /tdd → /code-review → /verify pre-pr
- Broken build: /build-fix · Coverage gaps: /test-coverage · Cleanup: /refactor-clean
- Verification gate (before "done", before PR): /verify [quick|pre-commit|full|pre-pr]
- Session state persists via hooks to .claude/sessions/; milestones: /checkpoint; extract patterns: /learn
- Structure questions: the graphify plugin (declared in `.claude/settings.json`; needs `uv`) — `/graphify .` builds the graph, then its MCP tools and hooks steer searches to it. Never set a hosted backend key (e.g. `GEMINI_API_KEY`) for this repo without data-protection sign-off.
- Harness code changes: `bash .claude/harness/test.sh`

## SDLC (backlog-driven delivery)
Specs in `.claude/backlog/` (format: backlog-spec skill). Define with /feature, manage with /backlog. Execute with **/sprint** — ONE automated, independent runner: give it a scope and a parallelism and it ratifies, builds each item in an isolated worktree, decides blockers, merges to `dev` with gates green on the merged tree, pushes, and writes a close report. It runs detached and never asks mid-sprint. Audit with /sprint-review.

**Deciding is delegated.** Blockers are ruled on under `.claude/harness/decision-doctrine.md` — security first, then long-term architecture — by the runner's decide pass (in a sprint) or the `arbiter` agent (in a session). Only the doctrine's §3 hard limits are parked, and reported at the end. Every ruling is written into the item spec and journalled, so any of them can be audited or reversed.

**Status authority** — agents may resolve an open question, clear a stale `blocked`, flip a DoR-passing spec to `ready` (reset `attempts: 0`), and flip it to `done` once it is merged into `dev` with gates green on the merged tree. Every agent-made status change names its actor in the commit body — the message is the only audit trail that survives.

## Learned skills
`.claude/skills/learned/` accumulates repo-specific patterns via /learn — check it when a problem feels familiar.
