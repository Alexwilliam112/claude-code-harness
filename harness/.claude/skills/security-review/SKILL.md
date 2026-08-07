---
name: security-review
description: Security methodology and universal checklist used by the security-reviewer agent and /verify's security gate. Use when touching auth, user input, endpoints, uploads, payments, or secrets.
---

# Security Review

Trust boundaries first: enumerate where data enters (HTTP, queues, files, webhooks, CLI args) and what privileged resources it can reach. Review flows, not files.

## Universal checklist
1. **Secrets** — none in source/diff/logs. Committed secret = rotate, not just remove.
2. **Injection** — trace every user input to its sinks (SQL, shell, template, path, deserialize). Parameterize/escape at the sink, validate at the boundary.
3. **AuthN** — identity verified with the project's declared auth (see manifest stack); token/session validation on every non-public route.
4. **AuthZ** — object-level checks (IDOR!): can A access B's resource by ID swap? Role checks server-side, never trust client flags.
5. **Output** — XSS escaping, no stack traces/internal IDs to clients, PII out of logs.
6. **SSRF/traversal** — user-controlled URLs/paths validated against allowlists.
7. **Crypto** — modern KDF for passwords (bcrypt/argon2), no home-rolled crypto, TLS everywhere.
8. **Races on value** — money/quota/uniqueness operations atomic (transaction/lock), not check-then-act.
9. **Dependencies** — ecosystem audit tool when available; flag known-vulnerable directs.
10. **Abuse** (full tier) — rate limits on auth and expensive endpoints; upload size/type constraints.

## Domain add-ons (apply when the manifest declares them)
- **Payments/money**: no float arithmetic on amounts; double-entry consistency; audit logging on movements; idempotency keys on charge operations.
- **Blockchain**: signature verification server-side; private keys never logged/stored; simulate before send.
- **ML/AI**: prompt-injection surfaces; PII scrubbing before third-party model calls; output used as code/commands treated as untrusted.

## Not-findings (skip the noise)
`.env.example` placeholders, clearly-marked test fixtures, checksum-purpose hashes, dev-only configs behind explicit env guards.

Severity + report format: as in code-review-checklist; CRITICAL/HIGH block. Always give the concrete exploit scenario and the fix.
