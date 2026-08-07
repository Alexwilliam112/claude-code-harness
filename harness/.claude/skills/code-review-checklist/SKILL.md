---
name: code-review-checklist
description: The shared review checklist consumed by the code-reviewer agent and /code-review. Severity definitions and per-dimension checks, tier-scaled.
---

# Code Review Checklist

Review the DIFF in file context. Verify each candidate finding with a concrete failing scenario before reporting; drop what you can't substantiate.

## Correctness (CRITICAL/HIGH)
- Logic errors: off-by-one, inverted conditions, wrong operator precedence, bad merge of branches.
- Error paths: what happens when the call fails/returns empty/times out? Swallowed exceptions?
- Nullability: every newly-dereferenced value provably non-null on all paths?
- State & concurrency: shared mutable state, check-then-act races, missing idempotency on retries.
- Contract breaks: changed signatures/formats — all callers updated? Serialized/persisted shapes still compatible?
- Resource leaks: opened files/connections/listeners closed on all paths including error.

## Security (CRITICAL) — quick pass; full pass belongs to security-reviewer
Secrets in diff · injection at new sinks · missing authz on new endpoints · unescaped output.

## Quality (MEDIUM, standard/full tier)
- New logic without tests; tests that don't assert.
- Duplication of an existing util/helper (search before accepting new ones).
- Performance traps on realistic data: N+1 queries, O(n²) on unbounded input, sync I/O in hot paths.
- Debug artifacts, dead code introduced, TODOs without a tracking reference.

## Style (LOW) — only what the profile's linter DOESN'T already catch
Misleading names, comment/code mismatch, inconsistent idiom vs surrounding file.

## Verdict
APPROVE (no CRITICAL/HIGH) · APPROVE WITH CHANGES (MEDIUM only) · BLOCK (any CRITICAL/HIGH). List findings most-severe-first with file:line, failing scenario, and a concrete fix.
