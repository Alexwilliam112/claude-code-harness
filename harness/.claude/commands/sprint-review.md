---
description: Morning review after a backlog run — shipped items with evidence, blocked items walked through decision-by-decision, answers written back into specs.
argument-hint: "[run date YYYY-MM-DD, default latest]"
---

# /sprint-review

1. Load the run: `.claude/backlog/runs/<date>-run.md` (or `-attended.md`) — `$ARGUMENTS` date or latest. Plus `<date>-DECISIONS.md` if present, and current spec statuses.
2. **Report first** (compact):
   - Shipped → needs-review items: title, PR link, gate evidence, one-line summary each.
   - Blocked: count and one-line reasons.
   - Budget: turns/cost/time per item from the journal.
3. **Review shipped**: offer to walk PRs one by one (diff summary + the spec's acceptance criteria as the review checklist). User approves → status `done`. User requests changes → append feedback to the spec's Notes, flip to `ready` (it re-runs next sprint).
4. **Walk decisions** one at a time from DECISIONS.md: present the question, options, agent recommendation → capture the user's answer → append to the item spec's Notes & decisions → flip item to `ready` and reset `attempts: 0`. Mention that the item's branch (`harness/<id>`) holds the preserved WIP — the next run resumes from it. When all entries are resolved, note that in the DECISIONS file header.
5. **Close**: regenerate the backlog index; ask whether to schedule/kick the next run (/run-backlog). If the journal shows recurring failure patterns (same gate failing across items, spec ambiguity), run /learn on it and suggest a spec-template tweak.
