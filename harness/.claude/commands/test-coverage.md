---
description: Analyze test coverage, find the riskiest gaps, and generate meaningful tests to close them.
argument-hint: "[path or module to focus on]"
---

# /test-coverage

1. Run the profile's coverage command (`commands.testCoverage`, else `commands.test` and say coverage tooling is missing — offer to set it up).
2. Rank gaps by RISK, not by percentage: untested error paths and boundary logic in core modules first; generated/trivial code last.
3. For each gap worth closing (focus on `$ARGUMENTS` if given): write tests per `.claude/skills/tdd-workflow/SKILL.md` case-order — failure paths, boundaries, then happy path. No assertion-free padding tests.
4. Re-run coverage; report before → after per file and overall vs the tier's bar.
