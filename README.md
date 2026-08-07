# Claude Code Harness

A universal, stack-agnostic Claude Code harness — install once into any repo (JS/TS, Python, Go, Rust, PHP, Ruby, JVM, …) and get the same enterprise-grade workflow with zero per-repo harness customization. **Detect, never assume**: every hook, command, and agent resolves the repo's real toolchain at runtime.

Distilled from [everything-claude-code](https://github.com/affaan-m/everything-claude-code) (see `PLAN.md` for the full design and reuse map), rebuilt around three ideas it lacked: a **detection layer**, a **repo manifest with rigor tiers**, and an **SDLC loop with autonomous execution**.

## Install

```bash
./install.sh /path/to/your/project
cd /path/to/your/project && claude
> /init-harness
```

`install.sh` copies `harness/` (a `CLAUDE.md` + `.claude/` tree) into the target; existing files are kept unless `--force`; repo-specific files (manifest, backlog, sessions, configs) are never clobbered. `/init-harness` then interviews you briefly and writes the repo's manifest, tunes agents, and generates `dev.sh` (one command → running local dev incl. docker + migrations).

## How it adapts to each repo

| Layer | File | Role |
|---|---|---|
| Detection | `.claude/project-profile.json` (auto) | languages, package managers, canonical build/test/lint/format/typecheck/dev commands — priority: env > overrides > manifests > lockfiles > Makefile/justfile |
| Manifest | `.claude/ARCHITECTURE.md` | what the project IS: type, stack, architecture, criticality, **rigor tier** (lean / standard / full) that scales every requirement |
| Agent tuning | `.claude/agents-config.json` | per-agent model & effort, applied to agent frontmatter by script |
| Runner | `.claude/runner.json` | unattended-run budgets, concurrency, permission surface |

## What's inside `harness/`

- **10 agents** — planner, architect, explorer, code-reviewer, security-reviewer, test-guide, build-fixer, e2e-runner, refactor-cleaner, doc-updater. All profile-aware, models set per repo.
- **19 commands** — `/init-harness`, `/profile`, `/verify`, `/plan`, `/tdd`, `/code-review`, `/build-fix`, `/refactor-clean`, `/test-coverage`, `/checkpoint`, `/eval`, `/learn`, `/orchestrate`, `/update-docs`, `/feature`, `/backlog`, `/sprint`, `/sprint-review`, `/run-backlog`.
- **6 rules** (loaded every session via CLAUDE.md) — core, testing, style, git, orchestration, context economy. Tier-scaled.
- **7 skills** — verification-loop, tdd-workflow, code-review-checklist, security-review, eval-harness, strategic-compact, backlog-spec. Plus `skills/learned/` grown by `/learn`.
- **6 hooks** (`.claude/settings.json` → `.claude/harness/hooks/`) — session briefing on start, session persistence on end, pre-compact state save, dev-server & force-push guards, stray-doc blocker, post-edit format/typecheck/debug-artifact feedback, stop-time secret audit. All zero-dep Node, cross-platform, fail-open.
- **SDLC runner** (`.claude/harness/runner/`) — executes `ready` backlog items unattended: isolated git worktree + branch per item, headless Claude session with hard time/turn budgets, gates enforced, one PR per item, blockers written to `runs/<date>-DECISIONS.md` (the run never stalls or waits on a human), journal for `/sprint-review`. Hardened for real overnight runs: **work is never lost** (failed/interrupted attempts are WIP-committed to `harness/<id>` and resumed, not rebuilt), retries up to `max_attempts`, rate-limit backoff that doesn't consume attempts, circuit breaker on consecutive systemic failures, boot-time crash reconciliation, completion validation (a "completed" claim with an empty branch doesn't count), completion watchdog for finished-but-lingering sessions, SIGINT/SIGTERM cleanup (sessions killed, WIP preserved, items released), stranded-item diagnosis, live per-tool-call narration. Token-disciplined: unattended sessions run on a fixed model/effort tier (`runner.json`, default sonnet/high — never your session default) with per-item `model_tier` overrides, an optional `run_budget_usd` hard ceiling, and an efficiency contract in every prompt (scoped tests, no re-running green checks, no gold-plating).

## The SDLC loop

```
/feature  → spec with machine-checkable acceptance criteria (Definition of Ready gate)
/backlog  → groom, order, ratify ready
/sprint   → attended: parallel agent team, blockers escalate to you live
/run-backlog → unattended (overnight): PRs + evidence wait for morning
/sprint-review → approve/merge, answer parked decisions, items re-queue
```

Only humans flip specs to `ready` and items to `done`. First unattended runs are gated behind a supervised dry-run.

## Safety defaults

Runner never touches the default branch, never lowers a gate, never waits on a human; permission surface is an explicit allowlist (`runner.json`), never skip-permissions. Hooks block foreground dev servers, force-pushes to main, stray doc files, and committed secrets.

## Repo layout

```
harness/          the copy-paste payload (CLAUDE.md + .claude/)
install.sh        copies harness/ into a target repo, idempotently
PLAN.md           full design doc + status + reuse map vs the reference
.local/           reference repo studied (gitignored)
```
