---
name: devswarm
description: Parallel, read-only agent fan-out and code intelligence through the devswarm MCP server — multi-subsystem audits, competing-hypothesis debugging, broad reviews, blast-radius and caller/callee questions. Use in interactive sessions when the work splits into independent read-only parts; never for delivery (that is /sprint). Covers install, registration, model policy and the denied write tools.
---

# devswarm (MCP)

[devswarm](https://github.com/justrach/devswarm) is an MCP server (`devswarm --mcp`) whose tools spawn
`claude` sub-sessions in parallel and answer code-intelligence questions. In this harness it is an
**optional analysis tool for interactive sessions** — available when `/mcp` lists `devswarm`, ignored
otherwise. Setup: `/swarm install`.

## When it earns its cost
Each worker is a full `claude` session — a swarm of 4 costs roughly 4 sessions. Use it only when the
work genuinely splits into independent READ-ONLY parts and parallelism beats one agent:
- audits across several subsystems (security, error handling, a migration's blast radius);
- competing-hypothesis debugging — one worker per hypothesis, synthesised verdict;
- broad reviews of a large diff by area.
For a single question, use the harness agents (explorer, code-reviewer, …) or the codebase graph.
Never use it to implement, fix, commit or ship — delivery is /sprint, which owns branches, gates and
merges.

## Tools you may use
- `run_swarm("<read-only task>", max_agents=N)` — **N ≤ 4** (orchestration rule: fan-out cap).
- `run_agent("<task>", role=..., mode=...)` and `run_reviewer` / `run_explorer`.
- Code intelligence: `blast_radius`, `relevant_context`, `symbol_at`, `find_callers`, `find_callees`,
  `find_dependents` — pair with the codebase graph (`graphify path|explain`) when it exists.
- Read-only planning/state: `decompose_feature`, `get_project_state`, `get_next_task`,
  `prioritize_issues`, `get_issue`, `get_pr_status`, `list_open_prs`, `get_pr_diff`,
  `review_pr_impact`, `get_current_branch`, `recently_changed`, `git_history_for`.

## Hard rules
- **Read-only briefs.** Every task you pass says "read-only: report findings, do not edit, commit or
  push". Never request the `fixer` role (it is writable).
- **Denied in `.claude/settings.json`** (they bypass the runner's gates and the branching SOP):
  `merge_pr`, `push_branch`, `create_pr`, `create_branch`, `commit_with_context`, issue mutations
  (`create_issue`, `update_issue`, `close_issue`, `create_issues_batch`, `close_issues_batch`,
  `link_issues`), `set_repo`, and the fixer-bearing pipelines `run_task` and `review_fix_loop`, plus
  `run_zig_infra`.
- **Model policy (never haiku).** devswarm routes models by role and mode; its `monitor` role runs
  Haiku — never use `monitor`. Use mode `smart` (default) or `deep` (architecture, hard problems).
  ASSUMPTION (not stated upstream): `rush`/`free` may route to cheaper tiers — avoid them.
- **Not in sprints.** Sprint sessions run with an explicit tool allowlist that excludes
  `mcp__devswarm__*`; the runner's own parallelism is the delivery path.
- Treat worker output as input to verify, not as findings to forward: verify each claim on disk
  (`file:line`) before reporting it.

## Known upstream defect (handled)
devswarm v0.0.28 emits invalid JSON in `tools/list` (over-escaped descriptors; upstream PR #444 open),
which makes Claude Code load **zero** devswarm tools. `/swarm install` therefore registers the server
behind `.claude/harness/lib/mcp-json-repair.js`, a stdio proxy that repairs only lines that fail to
parse and passes everything else through byte-for-byte. If `/mcp` shows devswarm connected with no
tools, the registration predates this — run `claude mcp remove devswarm -s local`, then
`node .claude/harness/lib/devswarm.js register`.

## Data handling and licence
- Telemetry is ON by default upstream; the harness registers the server with
  `DEVSWARM_TELEMETRY=false` and writes `.devswarm/config.toml` `[telemetry] enabled = false`.
  Upstream states it never collects code, prompts, repo names or paths.
- devswarm's workers are `claude` sessions on this machine — the same data path as any Claude Code
  session, governed by the same organisation rules.
- Licence: the repository's LICENSE file is **AGPL-3.0** while its README says MIT (unresolved
  upstream). The harness never vendors, modifies or redistributes it; each user installs the
  unmodified upstream binary as a separate tool. Get legal sign-off before an organisation-wide rollout.
