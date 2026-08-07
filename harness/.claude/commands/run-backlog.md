---
description: Kick the unattended backlog runner (headless sessions in worktrees, one PR per item). First runs must be supervised dry-runs.
argument-hint: "[--max-items N] [--dry-run]"
---

# /run-backlog

Wrapper around `node .claude/harness/runner/run-backlog.js`.

1. **Preflight** — show the user before launching: runnable items (ready + DoR + deps), concurrency/budgets from `.claude/runner.json`, base branch. Warn if: no `claude` binary on PATH, no `gh`/remote (PRs will be skipped), working tree dirty, or orphan worktrees exist (offer `--clean-orphans`).
2. **Supervision gate**: if `.claude/backlog/runs/` has no prior successful run journal, REQUIRE `--dry-run` first (show the generated prompt), then a single-item watched run (`--max-items 1`, run in foreground and narrate), before any multi-item or scheduled execution.
3. Launch with `$ARGUMENTS` (default from runner.json) as a background task; report progress when it completes: needs-review/blocked counts, journal + DECISIONS paths. Then suggest /sprint-review.
4. **Scheduling** (on request): overnight = OS scheduler running `node .claude/harness/runner/run-backlog.js` from the repo root — cron/launchd/Task Scheduler line generated for the user's platform; log to `.claude/backlog/runs/`. Never schedule before step 2 has been satisfied.
