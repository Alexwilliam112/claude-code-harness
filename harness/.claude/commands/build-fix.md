---
description: Fix build/typecheck errors incrementally with minimal diffs until green.
---

# /build-fix

Spawn the **build-fixer** agent. It must:
1. Run the profile's build + typecheck commands, collect ALL errors.
2. Fix one at a time, minimal diffs, re-running after each — error count must go down monotonically; revert any fix that adds errors.
3. Stop after 3 failed attempts on the same error and report instead of thrashing.
4. Report initial → remaining counts, per-fix summary, any suppressions used.

Architectural root causes (circular deps, generics design) get flagged for /plan, not "fixed" heroically.
