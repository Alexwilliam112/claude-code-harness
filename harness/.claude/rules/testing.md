# Testing Rules (scaled by rigor tier)

Test commands come from the detected profile; required depth from the manifest's rigor tier.

| Requirement | lean | standard | full |
|---|---|---|---|
| Tests for new/changed logic | core logic only | required (unit + integration) | required |
| Bug fix starts with failing regression test | encouraged | required | required |
| Coverage gate on changed code | none | 80% (or repo's configured bar) | 80%+ |
| E2E on touched user-facing flows | no | encouraged | required |
| Test-first (RED→GREEN→REFACTOR) | optional | default for new behavior | default |

Every tier:
- Tests assert observable behavior, not implementation internals.
- Independent tests — own setup/teardown, no order dependence.
- Failure paths and boundaries (empty/null/max/unicode/concurrency) before exotic happy-path variants.
- Never delete or weaken a test to make a suite pass; report instead.
- Mock only true externals (network, clock, third-party). Never mock the unit under test.
