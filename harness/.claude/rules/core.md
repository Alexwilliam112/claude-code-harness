# Core Rules (always apply, every tier)

1. **No hardcoded secrets.** Keys, tokens, passwords come from env/config, never source. If you find a committed secret: stop, tell the user, it must be rotated — removal alone is not a fix.
2. **Validate at trust boundaries.** Anything crossing from user/network/file into the system gets validated (schema where available). Parameterized queries only.
3. **Verify before claiming done.** Run the profile's typecheck/lint/test/build for what you touched (`/verify`). "Done" without green gates is not done. Report failures faithfully — never weaken a gate to pass it.
4. **No debug artifacts in commits.** console.log/print/dbg! etc. out before committing (hooks warn; you fix).
5. **Errors are handled, not swallowed.** No empty catch blocks; failed operations surface actionable messages without leaking internals.
6. **Small, focused diffs.** Solve the asked problem; no drive-by refactors mixed into feature commits. Match the surrounding code's style and idiom.
7. **Respect the manifest.** `.claude/ARCHITECTURE.md` declares type, stack, architecture and rigor tier — conform, or propose changing it explicitly. Its rigor tier scales the testing/style rules; missing manifest = `standard`.
8. **Destructive actions need the user.** Deletes of non-trivial code, force-ops, schema-destroying migrations, anything irreversible outward-facing: confirm first (sprint runs: park it as blocked — doctrine §3 — and keep going).
