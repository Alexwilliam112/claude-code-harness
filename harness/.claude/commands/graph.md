---
description: Codebase knowledge graph (graphify) — build/refresh, status, or ask it a structural question. Code-only and local by default.
argument-hint: "[status | build | install | query <question> | path <A> <B> | explain <Symbol>]"
---

# /graph

Follow `.claude/skills/codebase-graph/SKILL.md`. Dispatch on `$ARGUMENTS` (default `status`):

- **status** → `node .claude/harness/lib/graph.js status`; report: installed?, built when, commits
  behind, and the next useful action.
- **build** → `node .claude/harness/lib/graph.js build` (runs `graphify extract . --code-only` with
  `GRAPHIFY_BACKEND=none`). Report node/edge counts if printed and where the report is. First build on a
  big repo: suggest a `.graphifyignore` for generated/vendored/fixture trees.
- **query / path / explain** → run `graphify query "<q>"`, `graphify path "<A>" "<B>"` or
  `graphify explain "<X>"`; answer from the subgraph, then read only the files it points to before
  stating facts (cite `file:line`).
- **install** → graphify is a third-party Python CLI (needs Python ≥3.11.5). Check `python3 --version`
  and for `uv`/`pipx`. Show the user the command and get their go-ahead before installing anything:
  `uv tool install graphifyy` (or `pipx install graphifyy`). The PyPI name is `graphifyy` (double y) —
  other `graphify*` packages are unaffiliated. After install: `/graph build`.

Never pass a hosted `--backend`, never run the `/graphify` skill over docs/images, and never use the
hosted MCP endpoint on this repo without explicit data-protection sign-off (see the skill's Privacy).
