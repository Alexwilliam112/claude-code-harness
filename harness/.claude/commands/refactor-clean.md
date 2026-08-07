---
description: Find and safely remove dead code, unused dependencies, and duplicates — test-gated, in small reviewable batches.
---

# /refactor-clean

Spawn the **refactor-cleaner** agent. Non-negotiables it must follow:
- Full test suite green BEFORE any removal; red batch → revert.
- Detection tools per detected stack, then manual reference-check every candidate (including dynamic/string references).
- Small batches, one commit per batch, risk-triaged (SAFE first; NEVER-list untouched).
- Report: removed, consolidated, skipped-as-risky with reasons, final test status.

If coverage is too thin to make removal safe, stop and recommend /tdd first.
