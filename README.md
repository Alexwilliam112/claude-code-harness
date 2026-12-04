# Claude Code Harness

A universal, stack-agnostic Claude Code harness — install once into any repo (JS/TS, Python, Go, Rust, PHP, Ruby, JVM, …) and get the same enterprise-grade workflow with zero per-repo harness customization. **Detect, never assume**: every hook, command, and agent resolves the repo's real toolchain at runtime.

Distilled from [everything-claude-code](https://github.com/affaan-m/everything-claude-code), rebuilt around three ideas it lacked: a **detection layer**, a **repo manifest with rigor tiers**, and an **SDLC loop with autonomous execution**.

## Install

```bash
./install.sh /path/to/your/project
cd /path/to/your/project && claude
> /init-harness
```

`install.sh` copies `harness/` (a `CLAUDE.md` + `.claude/` tree) into the target; existing files are kept unless `--force`; repo-specific files (manifest, backlog, sessions, configs) are never clobbered. `/init-harness` then interviews you briefly and writes the repo's manifest, tunes agents, and generates `dev.sh` (one command → running local dev incl. docker + migrations).

## How it adapts to each repo

| Layer | File | Role |
|---|---|---|
| Detection | `.claude/project-profile.json` (auto-generated, committed) | languages, package managers, canonical build/test/lint/format/typecheck/dev commands — priority: env > overrides > manifests > lockfiles > Makefile/justfile. Content-hash fingerprint: regenerates only when manifests actually change |
| Manifest | `.claude/ARCHITECTURE.md` | what the project IS: type, stack, architecture, criticality, **rigor tier** (lean / standard / full) that scales every requirement |
| Agent tuning | `.claude/agents-config.json` | per-agent model & effort, applied to agent frontmatter by script |
| Runner | `.claude/runner.json` | integration branch, parallelism, model tier, sprint budget, permission surface |

## What's inside `harness/`

- **11 agents** — planner, architect, **arbiter** (decision authority), explorer, code-reviewer, security-reviewer, test-guide, build-fixer, e2e-runner, refactor-cleaner, doc-updater. Pinned to exact model IDs per the model policy (never haiku: sonnet for mechanical work, opus for everything substantive).
- **20 commands** — `/init-harness`, `/profile`, `/graph`, `/swarm`, `/verify`, `/plan`, `/tdd`, `/code-review`, `/build-fix`, `/refactor-clean`, `/test-coverage`, `/checkpoint`, `/eval`, `/learn`, `/orchestrate`, `/update-docs`, `/feature`, `/backlog`, `/sprint`, `/sprint-review`.
- **6 rules** (loaded every session via CLAUDE.md) — core, testing, style, git (main → dev → feature branching SOP), orchestration (incl. delegated deciding and delegation economy), context economy. Tier-scaled.
- **9 skills** — verification-loop, tdd-workflow, code-review-checklist, security-review, eval-harness, strategic-compact, backlog-spec, codebase-graph, devswarm. Plus `skills/learned/` grown by `/learn`.
- **7 hooks** (`.claude/settings.json` → `.claude/harness/hooks/`) — session briefing on start (incl. a live sprint), session persistence on end, pre-compact state save, dev-server & force-push guards, stray-doc blocker, post-edit format/typecheck/debug-artifact feedback, subagent economy nudges, stop-time secret audit. All zero-dep Node, cross-platform, fail-open.
- **Decision doctrine** (`.claude/harness/decision-doctrine.md`) — the owner's standing delegation: security first, then long-term architecture; floor rules no option may break; the short list of hard limits that are parked rather than decided. Shared by the arbiter agent and the runner's decide pass so both rule alike.
- **Codebase graph** (optional, [graphify](https://github.com/Graphify-Labs/graphify)) — `/graph build` parses the repo locally with tree-sitter into `graphify-out/`; agents orient with `graphify query|path|explain` before broad Grep, sprint prompts point workers at it, and the runner refreshes it after every merge. **Code-only and local by contract**: every graphify process runs with `GRAPHIFY_BACKEND=none` (settings `env`, headless sessions, `lib/graph.js`) so no file content reaches a model provider; query logging is off; `graphify-out/` is gitignored. Absent CLI = no graph, nothing breaks.
- **Parallel fan-out** (optional, [devswarm](https://github.com/justrach/devswarm) MCP) — `/swarm` runs read-only multi-agent audits, competing-hypothesis debugging and broad reviews in interactive sessions (≤ 4 workers), plus code-intelligence tools (blast radius, callers/callees). `/swarm install` downloads one **pinned release, verified against SHA-256 digests held in the harness**, and registers it **per user** (`claude mcp add --scope local`, nothing committed) with **telemetry off**. Its write tools (`merge_pr`, `push_branch`, `create_pr`, …) are **denied** in settings.json — delivery stays with /sprint's gates. Licence caveat: upstream LICENSE file is AGPL-3.0 while its README says MIT; the harness never vendors or redistributes it.
- **Sprint runner** (`.claude/harness/runner/`) — see below. Committed zero-dep test suite (`bash .claude/harness/test.sh`), including an end-to-end sprint driven by a fake `claude` binary.

## The sprint runner — one automated, independent runner

There is no attended/unattended split. `/sprint <scope> parallel <N>` launches one detached process that owns the whole loop:

```
sprint.sh (keepalive) → supervise.js (runner) → run-backlog.js (builder, N parallel headless sessions)

ratify   scoped drafts that pass the Definition of Ready → ready
build    worktree + harness/<id> branch per item, cut from dev; dependency branches merged in first;
         retries resume from WIP; rate-limit backoff; circuit breaker; completion watchdog
decide   blocked items ruled on under the doctrine → spec amended, journalled, back to ready;
         reserved categories / repeat offenders parked (never retried forever)
integrate  serially, in dependency order: merge --no-ff into dev → sync deps → typecheck/lint/test
         on the MERGED tree → one bounded repair session → green: done + push, red: roll back
report   runs/<date>-sprint.md — shipped, decided on your behalf, parked, stranded, spend
```

Self-healing: the keepalive restarts a dead runner; a dead builder is respawned; an interrupted, unpushed merge is rolled back on restart; Ctrl-C/`/sprint stop` commits WIP and releases items. A sprint budget (`sprint_budget_usd` or `budget $X`) is a hard ceiling across builds, decisions and repairs.

## The SDLC loop

```
/feature        → spec with machine-checkable acceptance criteria (Definition of Ready)
/backlog        → groom, order
/sprint <ids> parallel <N> → the runner ships to dev, autonomously
/sprint-review  → audit the runner's rulings, answer parked items, re-queue
release         → PR dev → main, merged by a human
```

## Safety defaults

The runner never touches the default branch, never lowers a gate, never force-pushes, never deploys, never waits on a human; it refuses a dirty tree and refuses the default branch as its base. Its permission surface is an explicit allowlist (`runner.json`), never skip-permissions. Hooks block foreground dev servers, force-pushes to main, stray doc files, and committed secrets.

## Repo layout

```
harness/          the copy-paste payload (CLAUDE.md + .claude/)
install.sh        copies harness/ into a target repo, idempotently
.local/           reference repo studied (gitignored)
```
