# Project Harness

This repo runs the universal Claude Code harness: stack-agnostic, enterprise-grade, scaled to fit by this repo's manifest. Detect, never assume.

## How this repo is configured
- **Detected profile** — `.claude/project-profile.json` (auto; refresh via /profile). Canonical build/test/lint/format/typecheck/dev commands live there. NEVER hardcode a toolchain command that the profile provides.
- **Manifest** — `.claude/ARCHITECTURE.md`: project type, stack, architecture, and the **rigor tier** (lean | standard | full) that scales testing/style/verification requirements. Missing manifest → suggest /init-harness, act at `standard`.
- **Agent tuning** — `.claude/agents-config.json` (per-agent model/effort; applied via `node .claude/harness/lib/apply-agents-config.js`).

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

## SDLC (backlog-driven delivery)
Specs in `.claude/backlog/` (format: backlog-spec skill). Define with /feature, manage with /backlog. Execute: **/sprint** (attended — parallel agent team, blockers escalate to the human live) or **/run-backlog** (unattended — headless worktree sessions, one PR per item, blockers parked in runs/<date>-DECISIONS.md, never stalls). Review with /sprint-review. Only humans flip specs to `ready` or items to `done`.

## Learned skills
`.claude/skills/learned/` accumulates repo-specific patterns via /learn — check it when a problem feels familiar.
