---
description: Show the detected project profile (languages, package managers, canonical commands); refresh or override it.
argument-hint: "[refresh]"
---

# /profile

1. Run `node .claude/harness/lib/detect.js` (append `--refresh` if `$ARGUMENTS` contains `refresh`).
2. Show the summary to the user. Explain anything surprising (e.g. why that package manager won — the detection priority is env var > project config > manifest > lockfile > global > fallback).
3. If something is wrong or missing, offer to fix it via `.claude/profile-overrides.json` — same shape as the profile, only the keys to override, `commands` merged key-wise:
```json
{ "commands": { "test": "make test-unit", "dev": "docker compose up" } }
```
Overrides always win over detection. After writing overrides, re-run with `--refresh` and confirm.
