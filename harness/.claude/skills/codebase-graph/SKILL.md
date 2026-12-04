---
name: codebase-graph
description: Orient in a codebase through its knowledge graph (graphify) instead of broad Grep/Read sweeps — query, path and explain before reading files. Use for "how does X work / what connects X to Y / where is Z used", pre-change recon, planning and review, whenever graphify-out/graph.json exists. Also covers building and refreshing the graph and its privacy rules.
---

# Codebase graph (graphify)

[graphify](https://github.com/Graphify-Labs/graphify) (PyPI `graphifyy`, CLI `graphify`, Apache-2.0)
parses the repo with tree-sitter into `graphify-out/graph.json` plus a human summary
`graphify-out/GRAPH_REPORT.md`. Optional: if `graphify` is not on PATH or `.claude/graph.json` sets
`enabled: false`, skip this skill — nothing else in the harness depends on it.

## Use it to decide WHERE to read, never instead of reading
1. **Orient** — `graphify query "<question>"` returns a scoped subgraph (defaults: budget 2000, depth 2;
   tune with `--budget N` / `--depth N`, drop tests with `--no-tests`, `--exclude '<regex>'`).
2. **Connect** — `graphify path "<A>" "<B>"` for how two symbols/modules relate (call chains,
   dependencies, the seam a change crosses).
3. **Zoom** — `graphify explain "<Symbol>"` for one node and its neighbours (callers, callees, owners).
4. **Then read** only the files the graph pointed at. The tree on disk is the truth for exact code; the
   graph is a map. Edges are tagged `EXTRACTED` (read from source) or `INFERRED` (resolved) — treat
   INFERRED as a lead to verify, not a fact to cite.
5. Big-picture architecture questions: skim `graphify-out/GRAPH_REPORT.md` (most-connected components,
   subsystems, key paths) — don't paste it whole into context.

A name matching several nodes is refused with candidates listed — pick one and re-ask. If the graph is
**stale** (the session briefing says N commits behind), trust it for structure, verify anything recent
on disk, and refresh when convenient.

## In a sprint worktree
`graphify-out/` is gitignored, so a fresh worktree has no graph. The runner's prompt gives the main
checkout's path — pass it explicitly: `graphify query "<q>" --graph <path>/graphify-out/graph.json`.
The runner refreshes that graph after every merge into `dev`.

## Build / refresh — `/graph build` or `node .claude/harness/lib/graph.js build`
Runs `graphify extract . --code-only` (incremental via graphify's own cache), then
`graphify cluster-only . --no-viz` for `GRAPH_REPORT.md` — both model-free under
`GRAPHIFY_BACKEND=none` (the report prints `Token cost: 0 input · 0 output`). Exclusions: `.gitignore`
is honoured; the build ensures a root `.graphifyignore` excludes `.claude/` (the harness's own code
would otherwise dominate the graph) and `graphify-out/`. Add project rules there, one pattern per line
— generated code, fixtures, vendored trees, `package.json` in npm monorepos.

## Privacy — non-negotiable (organisation data-handling rules apply)
- **Code-only, local, always by default.** The harness runs every graphify process with
  `GRAPHIFY_BACKEND=none` (settings.json `env`, headless sessions, lib/graph.js) — code is parsed
  locally and nothing leaves the machine. Without it graphify auto-selects an LLM provider from
  whatever API key is in the environment (one supported provider routes to servers abroad).
- Query text is not logged (`GRAPHIFY_QUERY_LOG_DISABLE=1`).
- **Never** run `/graphify` over docs/PDFs/images, `graphify add`, a hosted `--backend`, the hosted MCP
  endpoint, or `graphify prs --triage` on this repo's content without explicit data-protection sign-off
  — those send file contents to a model provider. `ollama` (fully local) is the only semantic backend
  that keeps data on the machine; set it in `.claude/graph.json` if the repo wants doc semantics.
- `graphify-out/` holds code-derived content: it stays gitignored unless the repo decides otherwise.

## Optional extras (owner's call, not defaults)
- `graphify hook install` — git hooks that rebuild on commit/checkout (per clone).
- `graphify claude install --project` — graphify's own Claude Code skill and search-nudge hook. The
  harness already covers orientation; adding it duplicates nudges.
