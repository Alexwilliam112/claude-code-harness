---
name: tdd-workflow
description: RED-GREEN-REFACTOR methodology, language-agnostic. Single source of truth for test-first development; used by /tdd and the test-guide agent.
---

# TDD Workflow

Use the repo's existing test framework — find the nearest test file and mirror its conventions (runner, assertion style, file placement, naming).

## The cycle
1. **Interfaces first** — sketch the signature/contract the test will call.
2. **RED** — write the test for the next small behavior. Run it (profile's test command, scoped to the file). It must FAIL for the right reason (assertion, not import error).
3. **GREEN** — minimum code to pass. Run again.
4. **REFACTOR** — improve names/structure/duplication with tests green. Re-run.
5. Repeat per behavior. Then run the whole affected suite + coverage on standard/full tier.

## Test case order (write in this order)
1. Core happy path (one).
2. Realistic failure paths — bad input, dependency down, permission denied.
3. Boundaries — empty, null/none, zero, max, unicode, duplicates.
4. Concurrency/idempotency where state is shared or operations retry.

## Bug-fix variant
Reproduce as a failing test first → fix → green → commit test+fix together. The test is the proof and the regression guard.

## Discipline
- Test behavior through the public surface; internals stay refactorable.
- One behavior per test; name = the behavior ("rejects expired token"), not "test2".
- Arrange-Act-Assert visible; independent setup per test.
- Mock only true externals. If mocking gets heavy, the design wants decomposing — flag it.
