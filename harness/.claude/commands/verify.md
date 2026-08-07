---
description: Run the verification gate sequence (build, typecheck, lint, tests, security, diff) scaled by rigor tier. Scopes: quick | pre-commit | full | pre-pr.
argument-hint: "[quick|pre-commit|full|pre-pr]"
---

# /verify

Follow `.claude/skills/verification-loop/SKILL.md` exactly. Scope from `$ARGUMENTS` (default `full`).

- Commands from `.claude/project-profile.json` (run `node .claude/harness/lib/detect.js` if missing); tier from `.claude/ARCHITECTURE.md`.
- Run gates in order; stop at first hard failure and report it with the fix path (build-fixer for build/type errors).
- A gate with no detected command = SKIPPED, stated in the report — never silently OK.
- End with the standard report block and the honest READY/NOT READY verdict. Never soften a failure.
