# Git Rules

## Branching SOP (non-negotiable)

default branch (`main`) → `dev` → feature branches. Work flows one way, upward.

- **The default branch is UNTOUCHABLE.** Never commit to it, push to it, or merge into it locally. It changes only when a PR from `dev` is merged by a human in the host UI.
- **`dev` is the integration branch** (runner.json `base_branch`; created from the default branch on the first sprint). Feature branches reach `dev` by PR, or — in a /sprint — by the sprint runner's local `--no-ff` merge after gates pass on the merged tree, followed by `git push origin dev`.
- **All work happens on a feature branch** cut from `dev` (`feat/…`, `fix/…`, `harness/<id>` for backlog items). The only commits directly on `dev` are `--no-ff` merges and the runner's backlog bookkeeping.
- **Pushing:** agents may push `dev` and feature branches without asking. Never push the default branch.
- **Release is `dev` → default branch, by PR.** If asked to "merge to main", stop, say this rule applies, and open the PR instead.
- Use `git pull --ff-only` on shared branches — a `pull.rebase` config silently rebases merge-heavy branches.

## Everything else

- **Conventional commits**: `<type>: <description>` — types: feat, fix, refactor, docs, test, chore, perf, ci. Imperative, specific, body only when the why isn't obvious.
- **Commit only when asked** (interactive sessions) or when the workflow requires it (/sprint, /checkpoint). Sprints commit, merge to `dev` and push autonomously. Never `git add -A` blindly — stage what belongs to the change.
- **No force-push to the default branch or `dev`** (hook enforces for the default branch). Feature branches: `--force-with-lease` only.
- **PRs**: summarize from the full branch diff (`git diff dev...HEAD` for a feature branch, `git diff main...dev` for a release), not the last commit. Include test evidence. Reference the backlog item/issue.
- **Pre-commit review**: run `/verify pre-commit` scope; check the diff yourself for secrets and debug artifacts — hooks are the net, not the excuse.
- Never rewrite published history or amend other people's commits.
