---
description: Review uncommitted changes (or a given ref range) for correctness, security, and quality; severity-ranked findings with fixes.
argument-hint: "[base-ref (default HEAD)]"
---

# /code-review

1. Determine the diff: `$ARGUMENTS` as base ref if given, else uncommitted changes vs HEAD.
2. Spawn the **code-reviewer** agent on that diff. If the diff touches auth, user input, endpoints, secrets, or money, ALSO spawn **security-reviewer** — in parallel, same message.
3. Merge results, dedupe, present findings most-severe-first with the final verdict (APPROVE / APPROVE WITH CHANGES / BLOCK).
4. Offer to fix CRITICAL/HIGH findings immediately; re-run the affected gates after fixes.
