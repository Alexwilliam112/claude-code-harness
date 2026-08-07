---
description: Kick the unattended backlog runner (headless sessions in worktrees, one PR per item). First runs must be supervised dry-runs.
argument-hint: "[--max-items N] [--dry-run]"
---

# /run-backlog

Wrapper around `node .claude/harness/runner/run-backlog.js`.

1. **Preflight** — show the user before launching: selected items incl. dependency chains, **stranded items with reasons** (the runner diagnoses these — never let them pass silently), model/effort (`runner.json` — fixed tier per run, `model_tier` per spec overrides; unattended work never inherits the session default), `run_budget_usd` if set, concurrency, base branch. Warn if: no `claude` binary on PATH, no `gh`/remote (PRs will be skipped), working tree dirty, or unknown worktree residue exists (offer `--clean-orphans`; known crash residue self-heals at boot — WIP is preserved on `harness/<id>` branches and items return to `ready`).
2. **Supervision gate**: if `.claude/backlog/runs/` has no prior successful run journal, REQUIRE `--dry-run` first (show the generated prompt), then a single-item watched run (`--max-items 1`, run in foreground and narrate), before any multi-item or scheduled execution.
3. Launch with `$ARGUMENTS` (default from runner.json) as a background task; report when it completes: needs-review/blocked/deferred counts, dollars spent vs budget, journal + DECISIONS paths. Then suggest /sprint-review. (Failed attempts auto-retry up to `max_attempts`, resuming from WIP-preserved branches; rate limits back off without consuming attempts; a circuit breaker cools down after repeated systemic failures — Ctrl-C is safe: sessions are killed, WIP preserved, items released.)
4. **Scheduling** (on request): overnight = OS scheduler running `node .claude/harness/runner/run-backlog.js` from the repo root — cron/launchd/Task Scheduler line generated for the user's platform; log to `.claude/backlog/runs/`. Never schedule before step 2 has been satisfied.
