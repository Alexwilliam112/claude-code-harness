---
description: Launch the autonomous sprint runner — give it a scope and a parallelism; it ratifies, builds in isolated worktrees, decides blockers, merges to dev with gates green on the merged tree, pushes, and reports. Runs detached; never asks mid-sprint.
argument-hint: "[item ids or range, e.g. 001-009 | all] [parallel N] [budget $X] | status | stop"
---

# /sprint

One runner, fully automated and independent of this session: `.claude/harness/runner/sprint.sh`
(keepalive) → `supervise.js` (the runner) → `run-backlog.js` (builder, K parallel headless sessions).
The owner gives two things — the **scope** and the **parallelism**. Everything else is decided under
`.claude/harness/decision-doctrine.md`; only its §3 hard limits are parked, and only reported at the end.

## Verbs
- `/sprint status` → run `node .claude/harness/runner/supervise.js --status` and summarize. Stop.
- `/sprint stop` → run `node .claude/harness/runner/supervise.js --stop` and report (WIP is committed
  to `harness/<id>` branches, items released to `ready`). Stop.

## Launch
1. **Parse `$ARGUMENTS`.** Scope: ids (`001,004`), ranges (`001-009` → expand against existing spec
   ids), or `all`/empty (every ready item). Parallelism: `parallel N` (default: runner.json
   `concurrency`). Budget: `budget $X` (default: runner.json `sprint_budget_usd`).
2. **Preflight — no prompts, no confirmation.** Run, from the repo root:
   `node .claude/harness/runner/supervise.js --dry-run --only <ids> --concurrency <N> [--budget X]`
   It spends nothing. Fix what it reports that is yours to fix, without asking:
   - a scoped `draft` that fails the Definition of Ready → amend the spec (it is yours under the
     doctrine) so it passes; if it genuinely cannot, drop it from the scope and say why in the report;
   - stranded items (missing dependency outside scope) → add the dependency to the scope if it is
     ready/draft, otherwise drop the item and say why;
   - dirty working tree → commit it on a feature branch first if it is your work; if it is not yours,
     stop and tell the user (never stash or discard someone's changes);
   - `claude` not on PATH → stop and tell the user.
3. **Launch detached** (survives this session ending) — exactly this one command, nothing chained
   before or after it (it is allowlisted as-is; it creates the log directory itself):
   `.claude/harness/runner/sprint.sh --detach --only <ids> --concurrency <N> [--budget X]`
4. **Report once**: scope, parallelism, budget, base branch, log path, and how to check it
   (`/sprint status`), stop it (`/sprint stop`), and that the close report lands in
   `.claude/backlog/runs/<date>-sprint.md`. Do not poll it unless the user asks.

## What the runner does (for answering questions about it)
- **Ratify** scoped drafts that pass DoR → `ready` (actor-named commit).
- **Build**: a worktree + `harness/<id>` branch per item cut from `dev`; dependency branches merged in
  first; headless session on runner.json `model`/`effort` (per-spec `model_tier` overrides); retries
  resume from WIP; rate limits back off; circuit breaker; sprint budget is a hard ceiling.
- **Decide**: blocked items get a ruling under the doctrine, appended to the spec and journalled to
  `runs/<date>-DECISIONS.md`, and go back to `ready`. Reserved categories, items decided twice that
  still block, and repeated integration failures are **parked**, never retried forever.
- **Integrate**: serially in dependency order — `merge --no-ff` into `dev`, sync dependencies, run the
  profile's typecheck/lint/test on the **merged** tree, one bounded repair session if red, roll back
  if still red. Green → spec `done` (merge commit recorded), `dev` pushed.
- **Never**: touches the default branch, lowers a gate, force-pushes, deploys, or discards work.
- **Close**: report of shipped / decided-on-your-behalf / parked / stranded, `dev` pushed, exit.

Releasing `dev` → default branch stays a human-merged PR.
