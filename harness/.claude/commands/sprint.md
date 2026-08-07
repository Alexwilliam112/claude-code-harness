---
description: Attended sprint — run multiple ready backlog items in parallel with agent workers in isolated worktrees, human as sprint lead. Blockers escalate to you live.
argument-hint: "[n items | item ids | 'feature <id>' for single-feature team mode]"
---

# /sprint

You are the sprint lead's assistant; the human is present. Same specs/gates/journal as the unattended runner — the difference is escalation: stuck agents ask the human NOW instead of parking items.

## Setup
1. Load ready items: pick top `$ARGUMENTS` (default 2, max 4 attended) DoR-valid items in dependency order — or the specific ids given.
2. Per item: `git worktree add ../.harness-worktrees/<repo>/<id> -b harness/<id> <default-branch>`.
3. Announce the board: item ↔ worktree ↔ branch.

## Execution
4. Spawn one worker agent per item IN PARALLEL (one message, multiple Task calls; model/effort per agents-config). Worker brief = spec body + manifest summary + profile commands + the unattended runner's working rules and definition-of-done (see `.claude/harness/runner/run-backlog.js` buildPrompt) with ONE change: on a decision you can't make, STOP and RETURN the question instead of writing a blocked result.
5. As workers return:
   - **Question returned** → put it to the user immediately (AskUserQuestion with options if fittable), append the answer to the spec's Notes, relaunch the worker with the answer.
   - **Item done** → tell the user it's ready to review NOW (PR or branch diff); keep other workers running. Feedback → relaunch worker with it; approval → status `done`.
6. User can steer anytime: cancel an item (remove worktree, status back to ready), hot-add another, reprioritize.

## Single-feature team mode (`feature <id>`)
Planner decomposes the item into parallelizable subtasks (each with its own mini acceptance criteria) → user confirms the split → parallel workers, one subtask each, same worktree-per-worker → integrator step: merge branches into `harness/<id>`, resolve conflicts, run the FULL completion contract on the combined result.

## Close
7. Update spec statuses + regenerate index; journal to `.claude/backlog/runs/<date>-attended.md` (same format as runner journals + a "Human decisions" section); remove worktrees (branches stay). Suggest /learn if patterns emerged.
