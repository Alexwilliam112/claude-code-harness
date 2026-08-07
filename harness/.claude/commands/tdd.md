---
description: Implement a feature or fix test-first (RED-GREEN-REFACTOR) per the repo's rigor tier.
argument-hint: "<behavior to implement or bug to fix>"
---

# /tdd

Follow `.claude/skills/tdd-workflow/SKILL.md` for `$ARGUMENTS`.

- Test framework/conventions: mirror the nearest existing test file; commands from the profile.
- New behavior: interface → failing test (show it fail) → minimal implementation → green → refactor.
- Bug: failing reproduction test FIRST, then the fix, committed together.
- Finish with the affected suite green and, on standard/full tier, coverage on changed code at the bar. Then suggest `/code-review`.

For larger features, spawn the **test-guide** agent to drive the cycle instead of doing it inline (settings from `.claude/agents-config.json`).
