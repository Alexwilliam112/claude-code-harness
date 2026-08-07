---
description: Create, verify against, or list named workflow checkpoints (state snapshots in git + log).
argument-hint: "[create|verify|list] [name]"
---

# /checkpoint

State lives in `.claude/checkpoints.log` (`<datetime> | <name> | <sha> | <tests> | <notes>`) plus today's session file.

- **create <name>**: run `/verify quick`; commit or stash-tag current state if the user agrees (`git stash push -m` or a WIP commit on the branch); append the log line; update `.claude/sessions/<date>-session.md` with done/in-progress/next.
- **verify <name>**: find the log line; compare now vs then — files changed since (`git diff --stat <sha>`), test pass rate now vs noted, build status. Report a compact CHECKPOINT COMPARISON block.
- **list**: show the log, newest first, marking which SHA is an ancestor of HEAD.

Default with no args: `create` with an auto name (`<branch>-<HHMM>`).
