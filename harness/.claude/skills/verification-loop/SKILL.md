---
name: verification-loop
description: The /verify methodology — profile-driven gate sequence (build, typecheck, lint, tests, security scan, diff review) scaled by rigor tier. Single source of truth for what "verified" means in this repo.
---

# Verification Loop

All commands come from the detected profile (`.claude/project-profile.json`); skip gates whose command is absent (and say so). Tier from `.claude/ARCHITECTURE.md`.

Token discipline: pipe potentially long outputs through `| tail -40` (build logs, full test runs) — you need the verdict and the failures, not the scrollback. Scope test runs to changed areas on `quick`/`pre-commit`; the full suite belongs to `full`/`pre-pr`.

## Gate sequence (stop at first hard failure)
1. **Build** — `commands.build`. Fail → stop, report, fix (or hand to build-fixer).
2. **Typecheck** — `commands.typecheck`. All errors with file:line.
3. **Lint** — `commands.lint`. Errors are failures; warnings reported.
4. **Tests** — `commands.test` (+ `commands.testCoverage` on standard/full). Coverage below the bar on changed code = failure on standard/full.
5. **Security scan** — grep modified files for secret patterns; debug artifacts; on full tier, run the ecosystem dep-audit if available.
6. **Diff review** — `git diff` stat + skim: unintended files? leftover scaffolding? missing error handling in new code?

## Scopes
- `quick` — gates 1-2.
- `pre-commit` — gates 1-5 on changed files.
- `full` (default) — all gates, whole project.
- `pre-pr` — full + e2e on touched flows (full tier) + confirm branch is not the default.

## Report format
```
VERIFICATION: PASS/FAIL   (tier: <tier>, scope: <scope>)
build OK | types OK | lint 2 warn | tests 41/41 82% | security OK | diff 6 files
Issues:
1. <file:line — issue — suggested fix>
Ready for PR: YES/NO
```
Rules: never mark PASS with a failing gate; a skipped gate is reported as SKIPPED (no command), not OK.
