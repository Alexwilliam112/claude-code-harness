# Git Rules

- **Conventional commits**: `<type>: <description>` — types: feat, fix, refactor, docs, test, chore, perf, ci. Imperative, specific, body only when the why isn't obvious.
- **Never commit directly to the default branch** for feature work; branch first (`feat/…`, `fix/…`, `harness/<id>` for backlog items). Solo docs/config tweaks on main are the user's call.
- **Commit only when asked** (interactive sessions) or when the workflow requires it (backlog runs, /checkpoint). Never `git add -A` blindly — stage what belongs to the change.
- **No force-push to the default branch** (hook enforces). Feature branches: `--force-with-lease` only.
- **PRs**: summarize from the full branch diff (`git diff <base>...HEAD`), not the last commit. Include test evidence. Reference the backlog item/issue.
- **Pre-commit review**: run `/verify pre-commit` scope; check the diff yourself for secrets and debug artifacts — hooks are the net, not the excuse.
- Never rewrite published history or amend other people's commits.
