---
description: Initialize the harness for this repo — capture stack & architecture, set rigor tier, tune agents, generate dev.sh. Run once per repo (or --refresh-dev to regenerate dev.sh).
argument-hint: "[--refresh-dev]"
---

# /init-harness

Guided repo initiation. Interview the user briefly (pre-fill everything detectable; ask ONLY what can't be inferred — 3-5 questions max, using one batched question round if possible).

If `$ARGUMENTS` contains `--refresh-dev`: skip to step 5 and only regenerate dev.sh from the current manifest + profile.

## 1. Detect
Run `node .claude/harness/lib/detect.js --refresh` and read `.claude/ARCHITECTURE.md` if it exists (offer to update rather than overwrite). Scan for signals: dirs (frontend/backend/services), CI configs, compose files, `.env.example`.

## 2. Interview (only the non-inferable)
Ask, with your detected guesses as defaults:
1. **Project type**: fullstack app / backend service / frontend app / CLI / library / infra?
2. **Criticality**: prototype / internal / production / production+money-or-PII?
3. **Rigor tier** (propose from type+criticality): lean / standard / full — explain in one line what each adds.
4. Anything the detection missed (DB? queue? auth provider? deploy target?) — one open question.

## 3. Write `.claude/ARCHITECTURE.md`
```markdown
---
schema_version: 1
project_type: <type>
criticality: <level>
rigor: <lean|standard|full>
architecture_style: <monolith|modular-monolith|microservices|serverless|cli|library>
stack:
  language: <primary>
  frontend: <or null>
  backend: <or null>
  database: <or null>
  cache: <or null>
  queue: <or null>
  auth: <or null>
  deploy: <or null>
integrations: [<external services>]
---

# Architecture

## Overview
<3-6 sentences: what this system does and how it's shaped>

## Components
<per component: responsibility, entry point, talks-to>

## Data flow
<the main request/data path in one short list>

## Constraints & conventions
<the rules of this codebase that aren't obvious from code>
```
Frontmatter must use exactly this flat/one-level shape (the harness parses it). Body: write from what you actually found — no boilerplate.

## 4. Tune agents
Set `.claude/agents-config.json` by tier. The shipped defaults encode the model policy (never haiku; low/easy mechanical agents on sonnet, everything substantive on opus at medium/high effort): lean → keep model pins, drop efforts one notch; standard → keep defaults; full → raise review agents' effort to high if criticality warrants the spend. Then run `node .claude/harness/lib/apply-agents-config.js` and show the result.

## 4b. Codebase graph (optional)
If `graphify` is on PATH: run `/graph build` (code-only, local) and propose a `.graphifyignore` for generated, vendored and fixture trees. If not: tell the user it is available (`uv tool install graphifyy`, Python ≥3.11.5, Apache-2.0) and what it buys — scoped structural queries instead of broad Grep sweeps — and install only on their go-ahead. Never configure a hosted backend.

## 4c. Parallel fan-out — devswarm (optional)
Mention `/swarm install` (devswarm MCP: parallel read-only audits/reviews; pinned, checksum-verified binary; registered per user with telemetry off; write tools denied; licence file AGPL-3.0 vs README MIT — flag it). Install only on the user's go-ahead.

## 5. Generate `dev.sh`
One command to a running local dev environment, derived from profile + manifest. Structure (adapt to what exists — include only applicable blocks):
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# 1. prerequisite checks: required runtimes/tools with versions (from profile), docker if compose declared — fail with a clear install hint
# 2. env: [ -f .env ] || cp .env.example .env  (warn to fill real values)
# 3. deps: install if lockfile newer than installed marker (pm from profile)
# 4. infra: docker compose up -d <declared services>; wait-for-healthy loop
# 5. migrations: the stack's migrate command (from profile.migrations)
# 6. seed (optional, guarded by --seed flag)
# 7. start dev server(s): profile commands.dev (fullstack: both, backend in background with logs to .dev-logs/)
```
Idempotent — safe to re-run. `chmod +x dev.sh`. Verify each command exists before writing it. Offer `dev.ps1` if the user is on Windows or asks.

## 6. Docs & housekeeping
- If README has no working setup section: add one (source of truth: what you just generated). Don't restructure an existing README.
- Append to `.gitignore` (idempotently): `.claude/sessions/`, `.claude-harness-result.json`, `.dev-logs/`. Do NOT ignore `.claude/project-profile.json` — it is committed so the detected commands are canonical and reviewable; if a previous install added it to `.gitignore`, remove that line.
- Summarize what was created and remind: backlog workflow starts with `/feature`.
