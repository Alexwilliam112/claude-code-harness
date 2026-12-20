---
description: Review a finished sprint — what shipped to dev, every decision the runner made on your behalf (audit or reverse), and the parked items only you can answer.
argument-hint: "[sprint date YYYY-MM-DD, default latest]"
---

# /sprint-review

The runner already merged and pushed everything that passed. This is the owner's audit, not an approval
gate — nothing here blocks shipped work.

1. **Load**: `.claude/backlog/runs/<date>-sprint.md` (`$ARGUMENTS` date or latest), the same date's
   `-DECISIONS.md` and `-run.md`, and current spec statuses. If a sprint is still running
   (`node .claude/harness/runner/supervise.js --status`), say so and review what has closed so far.
2. **Report first** (compact): shipped (merged into `dev`, gates green) with one line each; autonomous
   rulings (AUTO entries) with the decision in one line; parked items with the question; stranded
   items; spend vs budget.
3. **Audit rulings**: for each AUTO entry, show decision + rationale. If the user reverses one: append
   the correction to the spec's Notes (mark the earlier "Decision" section superseded), flip the item to
   `ready` with `attempts: 0` — if it already shipped, file a follow-up item instead of reopening.
4. **Answer parked items** one at a time (ESCALATED entries): question, options, runner
   recommendation → capture the answer → append it to the spec's Notes → flip to `ready`,
   `attempts: 0`. Its `harness/<id>` branch keeps any preserved WIP; the next sprint resumes it. Mark
   the DECISIONS entry `**RESOLVED <date>**` so the runner never re-reads it as open.
5. **Close**: regenerate the backlog index, commit the bookkeeping on a feature branch and merge it to
   `dev` (git rules), and offer the next `/sprint` over the re-queued items. Recurring failure patterns
   (same gate failing across items, spec ambiguity) → run /learn and suggest a spec-template tweak.
   Release (`dev` → default branch) stays a PR the owner merges. If `graphify-out/` exists, suggest
   `/graphify . --update` so the graph reflects what the sprint merged.
