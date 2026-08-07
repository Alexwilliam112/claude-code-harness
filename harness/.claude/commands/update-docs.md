---
description: Sync documentation from source of truth — README setup, env vars, scripts, architecture prose, codemaps if kept.
---

# /update-docs

Spawn the **doc-updater** agent. Priorities:
1. README setup instructions that actually run (verify against the profile; dev.sh is the canonical path if present).
2. Env var docs from `.env.example`.
3. `.claude/ARCHITECTURE.md` prose body if structure drifted (frontmatter changes need user approval — that's the rigor/type contract).
4. Codemaps only if the repo already keeps them.

Every command written must have been verified runnable; every path must exist. Report files updated + stale docs flagged for the user.
