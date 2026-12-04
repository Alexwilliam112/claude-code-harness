---
description: devswarm parallel fan-out — install/register the MCP server (pinned, checksum-verified, telemetry off), check status, or run a read-only swarm over a task.
argument-hint: "[status | install | <read-only task to fan out>]"
---

# /swarm

Follow `.claude/skills/devswarm/SKILL.md`. Dispatch on `$ARGUMENTS` (default `status`):

- **status** → `node .claude/harness/lib/devswarm.js status`; report binary, whether it matches the
  pinned digest, registration, telemetry. If not registered, offer `install`.
- **install** → devswarm is a third-party binary (licence: LICENSE file AGPL-3.0, README says MIT —
  say so). Tell the user what will happen and get their go-ahead, then:
  1. `node .claude/harness/lib/devswarm.js install` — downloads the PINNED release for this platform
     into `~/.local/bin` (override: `HARNESS_BIN_DIR`) and verifies its SHA-256 against the digest
     held in `lib/devswarm.js`; a mismatch installs nothing.
  2. `node .claude/harness/lib/devswarm.js register` — `claude mcp add devswarm --scope local` (this
     user, this project only — nothing committed), `REPO_PATH` = this repo, `DEVSWARM_TELEMETRY=false`;
     writes `.devswarm/config.toml` with telemetry disabled.
  3. Tell the user to restart the session (or run `/mcp`) so the tools load.
- **anything else** = a task. If the devswarm tools are not loaded, say so and stop. Otherwise decide
  whether it truly splits into independent read-only parts (skill: "When it earns its cost"); if not,
  use the matching harness agent instead and say why. If it does: `run_swarm("<task> — read-only:
  report findings with file:line, do not edit, commit or push", max_agents ≤ 4)`, mode `smart` or
  `deep`, never role `fixer`/`monitor`. Verify the synthesised findings on disk, then report.
