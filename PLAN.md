# Super Claude Code Harness — Improvement & Todo Plan

Goal: a **universal, project-agnostic Claude Code harness** installed once and reused across every project (JS/TS, Python, Go, Rust, PHP, mobile, infra, …) with **zero per-project customization of the harness itself**.

Design stance: **generic stack, enterprise-grade, scaled to fit** — the harness carries enterprise practices (security, verification, testing, observability of the process), but applies them proportionally to what the repo actually is (a fullstack app gets the full treatment; a small backend service or CLI gets a lean profile — never overkill). The scaling knob is a **repo-specific manifest** (Phase 1b): the harness looks for it in every working repo; if present it obeys it, if absent it initiates a short guided setup with the user and writes it.

End state: the harness runs a full **SDLC loop** (Phase 10) — features are specified with machine-checkable completion contracts and queued as a backlog, then executed by parallel agent teams in isolated worktrees with hard quality gates, in either of two supervision modes: **attended sprints** (human present as sprint lead — agents escalate blockers in real time, human reviews as work lands) or **unattended overnight runs** (blockers park with a diagnosis, PRs + evidence wait for the morning sprint review). Same specs, gates, and journal in both — supervision is a flag.

Reference studied: `.local/everything-claude-code` (affaan-m / WorldFlowAI fork). We keep its skeleton and workflow loops, replace its hardcoded stack assumptions with a runtime detection layer.

How to use this file: tick the checkboxes of items you want built, then start a session and say "implement the checked items in PLAN.md".

---

## Status — v0.1.0 shipped (2026-08-08)

The harness is BUILT and smoke-tested: `harness/` (copy-paste payload: CLAUDE.md + .claude/) + `install.sh`. Shipped: Phase 0 (skeleton, installer, README, VERSION — plugin manifests pending), Phase 1 (utils+detect+cache+overrides, `/profile`; validated on JS/pnpm, Python/uv, Go, Makefile fixtures), Phase 1b (manifest format+tiers, `/init-harness` incl. docs scaffold + dev.sh + agents-config generation — automated drift-check pending), Phase 2 (all hooks except PR-URL capture; all tested), Phase 3 (all 10 agents), Phase 4 (session persistence, `/learn`, learn-flagging — native-memory split pending), Phase 5 (all commands except a separate `/update-codemaps` — folded into `/update-docs`), Phase 6 (core + tier-scaled rules, manifest-driven), Phase 7 (7 skills — language pattern packs pending), Phase 10 complete (specs+DoR, backlog store, runner with worktrees/budgets/DECISIONS.md/dry-run gate, `/sprint` attended mode, `/sprint-review`).

**Not yet built** (the remaining unticked work): plugin/marketplace manifests, PR-URL capture hook, manifest drift-check heuristics, contexts (dev/research/review), statusline, MCP catalog, language pattern packs (js-ts/python/go/rust), committed fixture test-suite (Phase 9 — smoke tests were run manually), sprint metrics trends, native-memory split.

**v0.1.1 (2026-08-08)** — runner hardening, patterned on `.local/task-queue-runner.js` (a battle-tested production queue runner): SIGINT/SIGTERM cleanup, boot-time crash reconciliation, real retries with WIP-preserved resume branches (work is never rebuilt from zero), rate-limit backoff (attempt not consumed), circuit breaker, completion validation + leftover auto-commit, completion watchdog, stranded-item diagnosis, stream-json narration. Token discipline: fixed model/effort tier for unattended runs + per-spec `model_tier`, `run_budget_usd` ceiling, efficiency contract in prompts (scoped tests, cite green checks, no gold-plating). Fixed two v0.1.0 bugs: dependency chains were never selected within one run; the pool treated a *blocked* dependency as satisfied. Verified end-to-end with a fake-claude shim across 10 failure scenarios.

---

## Phase 0 — Foundation & Packaging

- [ ] Repo skeleton: `agents/`, `skills/`, `commands/`, `rules/`, `hooks/`, `contexts/`, `scripts/` (mirrors Claude Code extension mechanisms)
- [ ] Package as installable Claude Code plugin (`.claude-plugin/plugin.json` + `marketplace.json`) so any machine/project gets it via `/plugin install`
- [ ] Install/sync script (symlink or copy into `~/.claude/`) as fallback for non-plugin installs
- [ ] Root `README.md` documenting every component, install paths, and the design principle: *detect, never assume*
- [ ] Versioning + update flow (git pull → re-sync) so improvements propagate to all projects at once

## Phase 1 — Project Detection Layer (the core differentiator)

The single reason the reference repo fails "works everywhere": only package managers are auto-detected; everything else assumes Node/TypeScript. This layer fixes that.

- [ ] Port `scripts/lib/utils.js` from the reference (cross-platform file/path/exec/git helpers, fail-open logging) as our shared script foundation — don't rewrite it
- [ ] `scripts/lib/detect.js` (cross-platform Node, zero deps, built on utils.js): detect language(s), package manager, framework, monorepo layout — generalizes the reference's `package-manager.js`, which we port as-is for the PM slice
- [ ] Resolve a **project profile** — canonical commands for: `build`, `test`, `test:coverage`, `lint`, `format`, `typecheck`, `dev`, `e2e` — from manifests (package.json, pyproject.toml, Cargo.toml, go.mod, composer.json, Gemfile, Makefile, justfile, …)
- [ ] Detection priority chain (borrowed from reference's package-manager.js): env var → project override file → manifest → lockfile/toolchain files → global default → graceful "unknown" (skip, never crash)
- [ ] Cache profile at `.claude/project-profile.json`, refreshed on SessionStart when manifests change
- [ ] Every hook/command/agent reads the profile — **no toolchain command is ever hardcoded anywhere else**
- [ ] `/profile` command: show detected profile, override any field, force re-detection

## Phase 1b — Repo Manifest: Stacks & Architecture File (scaling knob)

Phase 1 detects *what the tooling is* (mechanical facts). This file declares *what the project is* (intent): its type, stack, architecture, and how much rigor is proportionate. Detection can't infer intent — this is the one repo-specific artifact, and the harness maintains it, not the user.

- [ ] Define the manifest format: `.claude/ARCHITECTURE.md` (human-readable, committed, reviewable) + machine-readable frontmatter the hooks/agents parse
- [ ] Manifest contents: project type (fullstack app / backend service / frontend app / CLI / library / infra), stack per layer (frontend, backend, DB, cache, queue, auth, deploy target), architecture style (monolith / modular monolith / microservice / serverless), external integrations, criticality tier
- [ ] **Rigor tiers** derived from project type + criticality — what "enterprise-grade but not overkill" means concretely:
  - `lean` (CLI, script, library, prototype): core rules + verify quick; no E2E, no coverage gate
  - `standard` (backend service, internal tool): + coverage gate, integration tests, security review on auth/input/API changes
  - `full` (fullstack app, public/revenue/PII-bearing): + E2E journeys, strict security review, eval harness, docs/codemap sync
- [ ] **SessionStart check**: manifest exists → load and inject as context; missing → tell the user and offer `/init-harness`
- [ ] `/init-harness` command — guided initiation with the user: propose answers pre-filled from Phase 1 detection + repo scan (dirs, manifests, CI files), ask only what can't be inferred (project type, criticality, target architecture), then write the manifest. Short interview, not a form — 3–5 questions max
- [ ] `/init-harness` also scaffolds **project setup & architecture docs** when missing: setup section (prerequisites, env vars from `.env.example`, install steps) and the architecture doc itself — generated from the captured stack, not hand-written boilerplate
- [ ] **Generate agents config `.claude/agents-config.json`** during initiation: repo-specific per-agent `model` + reasoning `effort` settings (e.g. planner/architect/security-reviewer on the strong model + high effort, build-fixer/doc-updater on the cheap model + low effort). Defaults derived from the manifest's rigor tier and criticality, then user-adjustable per repo; schema versioned. Consumed everywhere agents are spawned — Phase 3 agent definitions, `/orchestrate`, attended sprints, and the 10c runner all read it instead of hardcoding model choices, so cost/quality is tuned per project without touching the harness
- [ ] **Generate `dev.sh`** as the final step of initiation: a one-command local dev bootstrap derived from the captured stack & architecture — env/prerequisite checks (runtime versions, docker present), copy `.env.example` → `.env` if missing, `docker compose up -d` for declared infra services (DB, cache, queue), wait-for-healthy, run DB migrations, optional seed, then start the dev server(s). Idempotent and safe to re-run; the human runs `./dev.sh` and nothing else
- [ ] `dev.sh` variants & upkeep: Windows companion (`dev.ps1`) generated from the same profile; regenerate on demand via `/init-harness --refresh-dev`; drift check flags when manifest/compose/migration changes make it stale
- [ ] **Drift check**: on SessionStart (cheap heuristics), flag when detected reality diverges from the manifest (new lockfile, new service dir, framework change) and suggest updating it — covers `dev.sh` staleness too
- [ ] All downstream consumers read the manifest: rules pick the rigor tier automatically (replaces manual tier opt-in in Phase 6), `/verify` selects its check set, agents (planner/architect/security-reviewer) ground their output in declared architecture instead of guessing
- [ ] Manifest schema versioned so harness updates can migrate old files

## Phase 2 — Hooks (enforcement layer)

Rewrite the reference's hooks profile-aware; all scripts cross-platform Node.

- [ ] **SessionStart**: load project profile + recent session memory + learned skills index (one compact context injection)
- [ ] **PostToolUse (Edit/Write)**: auto-format edited file using profile's formatter (prettier/ruff/gofmt/rustfmt/…), silent no-op if none
- [ ] **PostToolUse (Edit/Write)**: incremental typecheck/lint of the edited file using profile commands, surface only errors for that file
- [ ] **PostToolUse (Edit/Write)**: debug-artifact warning (console.log / print / dbg! / fmt.Println — pattern chosen by detected language)
- [ ] **PreToolUse (Bash)**: block/redirect long-running dev servers to background-capable execution (tmux or `run_in_background`) so logs stay accessible
- [ ] **PreToolUse (Write)**: block stray doc-file creation (random .md/.txt) outside allowlist
- [ ] **Stop**: modified-files audit (debug artifacts, obvious secrets) before turn ends
- [ ] **PreCompact / SessionEnd**: persist session state (see Phase 4)
- [ ] **PostToolUse (Bash `gh pr create`)**: capture PR URL, echo review command
- [ ] Strategic-compact suggester: tool-call counter, suggest `/compact` at phase boundaries (threshold configurable via env)
- [ ] All hooks: fail-open (exit 0 on internal error), <100ms budget, no network calls

## Phase 3 — Agents (subagent roster)

Generalize the reference's 9 agents: strip stack-specific examples into skills, make each agent consume the project profile. Model & effort per agent come from the repo's `.claude/agents-config.json` (Phase 1b) — right-sized defaults (cheap for mechanical work, big for reasoning), never hardcoded in the agent files.

- [ ] `planner` — requirements → phased implementation plan, waits for confirmation
- [ ] `architect` — system design, trade-off analysis, ADR generation
- [ ] `code-reviewer` — quality/security review of diffs, severity-ranked (CRITICAL→LOW), language-agnostic checklist
- [ ] `security-reviewer` — OWASP-style audit, secrets scan, language-aware vulnerability patterns
- [ ] `test-guide` — TDD workflow enforcement using profile's test commands (rename from tdd-guide; supports non-TDD "tests-required" mode)
- [ ] `build-fixer` — minimal-diff build/type error resolution using profile's build command (any compiler, not just tsc)
- [ ] `e2e-runner` — E2E generation/execution; detect Playwright/Cypress/pytest-playwright/etc. from profile
- [ ] `refactor-cleaner` — dead-code detection & safe removal; tool selection by language (knip/ts-prune vs vulture vs cargo-udeps …)
- [ ] `doc-updater` — README/codemap sync from source of truth
- [ ] `explorer` — read-only codebase Q&A / onboarding agent (gap in reference)

## Phase 4 — Memory & Continuous Learning

The reference's best ideas — port them onto native memory where possible.

- [ ] Session persistence: SessionEnd/PreCompact hooks write dated session state (completed / in-progress / decisions / blockers / context-to-load) to a per-project location
- [ ] SessionStart surfaces the latest session state so work resumes seamlessly
- [ ] `/learn` command: extract reusable patterns mid-session (error resolutions, workarounds, debugging techniques) into `skills/learned/`
- [ ] Continuous-learning Stop hook: prompt pattern extraction only for substantial sessions (message-count threshold, configurable)
- [ ] Learned-skills hygiene: dedupe against existing skills, one pattern per file, index file for cheap recall
- [ ] Decide split: what lives in Claude Code native memory dir vs. repo-committed `.claude/` files (team-shared vs. personal)

## Phase 5 — Commands (slash workflows)

Thin invokers; logic lives in skills/agents. All profile-aware.

- [ ] `/plan` — invoke planner, wait for confirm
- [ ] `/tdd` (or `/test-first`) — test-driven implementation loop
- [ ] `/verify [quick|full|pre-commit|pre-pr]` — build → typecheck → lint → tests+coverage → secrets/debug-artifact scan → diff review, compact PASS/FAIL report; check set scaled by the manifest's rigor tier
- [ ] `/init-harness` — guided repo manifest initiation (defined in Phase 1b)
- [ ] `/code-review` — severity-ranked review of uncommitted changes
- [ ] `/checkpoint [create|verify|list]` — named git-state snapshots + comparison report
- [ ] `/eval [define|check|report|list]` — eval-driven development (capability + regression evals, pass@k metrics) in `.claude/evals/`
- [ ] `/learn` — manual pattern extraction (pairs with Phase 4)
- [ ] `/orchestrate [feature|bugfix|refactor|security|custom]` — chained agent workflows with structured handoffs (or native Workflow tool where available)
- [ ] `/build-fix` — incremental build error resolution
- [ ] `/refactor-clean` — dead code analysis + safe removal with test gates
- [ ] `/test-coverage` — coverage gap analysis + test generation
- [ ] `/update-docs` / `/update-codemaps` — regenerate docs/architecture maps from code
- [ ] `/profile` — show/override detected project profile (from Phase 1)

## Phase 6 — Rules (universal core + opt-in tiers)

Fix the reference's "one team's dogma as universal law" problem.

- [ ] **Core rules** (always on, truly universal): no hardcoded secrets, validate untrusted input, verify before claiming done, conventional commits, no debug artifacts in commits, small focused diffs
- [ ] **Tier: strict-testing**: TDD mandatory, coverage threshold (default 80%, configurable)
- [ ] **Tier: strict-style**: immutability, file-size limits, naming conventions
- [ ] Agent-orchestration rule: when to delegate, parallel-vs-sequential guidance
- [ ] Context/economy rule: MCP count limits, model-selection guidance (kept current — reference's is stale), avoid last-20%-of-context for big work
- [ ] Tier selection is driven by the Phase 1b manifest's rigor tier (`lean`/`standard`/`full`) — no manual per-project rule wiring; a project `CLAUDE.md` stub may only *raise* rigor above the manifest default, never redefine the harness

## Phase 7 — Skills (single source of truth per workflow)

Kill the reference's duplication (TDD in 3 places, review checklist in 4).

- [ ] `verification-loop` — the /verify methodology (referenced by command + hooks)
- [ ] `tdd-workflow` — RED/GREEN/REFACTOR methodology, language-agnostic with per-language pattern appendices
- [ ] `eval-harness` — EDD methodology, grader types, pass@k / pass^k
- [ ] `security-review` — universal checklist core + per-domain appendices (web, API, blockchain, ML) loaded on relevance
- [ ] `code-review-checklist` — shared by reviewer agent + command
- [ ] Language pattern skills, split per ecosystem and loaded only when profile matches: `js-ts-patterns`, `python-patterns`, `go-patterns`, `rust-patterns` (reference's backend/frontend-patterns content salvaged into js-ts)
- [ ] `strategic-compact` — when/why to compact (paired with the suggester hook)
- [ ] `project-guidelines-template` — template for the rare project that truly needs custom guidance

## Phase 8 — Contexts & Extras

- [ ] Context modes: `dev.md`, `research.md`, `review.md` (behavior priorities per mode)
- [ ] Statusline config: dir, branch, dirty flag, context-remaining %, model, time
- [ ] Curated MCP config catalog with placeholders + "keep <10 enabled" guidance
- [ ] Recommended permission allowlist (read-only commands pre-approved) to cut prompt fatigue

## Phase 9 — Testing & Validation of the Harness Itself

- [ ] Unit tests for `detect.js` against fixture projects (npm, pnpm, bun, poetry/uv, cargo, go, mixed monorepo)
- [ ] Hook tests: JSON-in/JSON-out contract, fail-open behavior, latency budget
- [ ] End-to-end smoke test: install harness into a scratch project of each ecosystem, run `/verify`, confirm zero-config correctness
- [ ] Runner tests: `run-backlog.js` against a fixture repo with a mock backlog and stubbed headless sessions — dependency ordering, budget kill, status transitions, crash-recovery resume, worktree cleanup
- [ ] Dogfood on 2–3 real Mekari projects; capture friction into Phase 4 learned skills; iterate

## Phase 10 — SDLC Layer: Feature Backlog & Autonomous Overnight Delivery

The end-state objective: the harness runs a real SDLC. Features are fully specified up front (everything Claude needs + how completion is checked), queued as a backlog, executed autonomously (e.g., overnight), and reviewed by the human in a sprint review. Every earlier phase becomes a building block here: Phase 1b manifest grounds the work, `/verify` + evals are the completion gates, agents are the workers, memory captures the learnings.

### 10a — Feature Definition (Definition of Ready)

- [ ] Feature spec format `.claude/backlog/<id>-<slug>.md`: user story & rationale, in-scope / out-of-scope, acceptance criteria (as capability evals), regression guard (what must not break), context pointers (files, docs, prior art), dependencies on other backlog items, priority, size estimate, rigor overrides
- [ ] **Completion contract per feature**: machine-checkable definition of done — acceptance evals pass (pass@k target), `/verify` green at the manifest's rigor tier, code-review + security-review gates pass, docs updated if tier requires
- [ ] `/feature define <name>` — guided spec authoring with the user: interview scope + acceptance criteria, auto-generate the eval definitions (Phase 5 `/eval define` under the hood), validate the spec against a **Definition of Ready checklist** (no ambiguity, testable criteria, bounded scope)
- [ ] DoR gate: a spec that fails readiness validation is marked `draft` and is never picked up by the autonomous runner — under-specified work waits for the human, it doesn't burn tokens overnight

### 10b — Backlog Management

- [ ] Backlog index `.claude/backlog/BACKLOG.md`: ordered list with status (`draft` / `ready` / `in-progress` / `needs-review` / `blocked` / `done`), priority, dependencies
- [ ] `/backlog [list|add|order|groom]` — manage the queue; `groom` re-validates DoR on all drafts and surfaces what's missing per item
- [ ] Dependency graph: runner executes in topological order; items whose dependencies aren't `done`/`needs-review` are skipped, not forced
- [ ] Backlog lives in the repo (committed) so it's reviewable, diffable, and shared with the team

### 10c — Autonomous Runner (overnight execution)

- [ ] Runner design: one headless Claude Code session per backlog item, each in an **isolated git worktree + feature branch**, one PR per completed item — main is never touched
- [ ] **`scripts/runner/run-backlog.js`** — the actual runner executable (cross-platform Node, zero deps, built on `scripts/lib/utils.js`): parse backlog index → filter `ready` + DoR-valid → topological order → per item: create worktree/branch → spawn headless `claude -p` (`--output-format stream-json`, dedicated unattended permission profile — never skip-permissions) with a generated prompt bundling spec + manifest + completion contract → monitor the stream, enforce per-item time/token budget (kill on breach) → parse result, update backlog status, append run journal → clean up worktree
- [ ] `scripts/runner/lib/`: worktree lifecycle helpers (create/list/cleanup, orphan detection), headless-session wrapper (spawn/stream-parse/timeout/kill), concurrency pool (run k items in parallel, dependency-aware)
- [ ] Crash recovery: runner is resumable — statuses written atomically per transition, so a killed/crashed run restarts safely (in-progress orphans detected via worktree scan and re-queued or flagged, never duplicated)
- [ ] Scheduler entry point: cron/launchd/Task Scheduler wrapper invoking `run-backlog.js` with run-level budget + max-items args; logs to `.claude/backlog/runs/`, log rotation for old runs
- [ ] Runner config file (`.claude/runner.json`): concurrency limit, per-item/per-run budgets, schedule window, notification target (optional push/webhook on run completion)
- [ ] Per-item execution loop: load manifest + spec → plan → implement (TDD per tier) → run completion contract → self-review (code-reviewer + security-reviewer agents) → fix findings → re-verify → open PR with evidence attached → mark `needs-review`; stage transitions use the reference's `/orchestrate` HANDOFF document format (context / findings / files modified / open questions) so each stage is auditable in the run journal
- [ ] **Failure protocol — the run never parks on a blocker**: unattended runs have no human to ask, so nothing may stall the sprint waiting on one. Max N attempts per gate; on exhaustion (or on hitting any decision the agent isn't authorized to make) mark the item `blocked`, write the diagnosis, and immediately move to the next item — never merge, never lower the gate, never loop forever, never wait
- [ ] **Blockers & decisions file** `.claude/backlog/runs/<date>-DECISIONS.md`: every blocker and every deferred decision from the run, consolidated in one reviewable doc — per entry: the item, what was tried, the specific decision needed from the human, options considered with trade-offs, and the agent's recommendation. The human works through this file after the sprint; answers are appended to the item specs and the items flip back to `ready` for the next run
- [ ] Guardrails for unattended runs: no pushes to main, no deploys, no destructive ops, no dependency major-upgrades unless the spec says so; secrets and prod configs untouchable; per-item and per-run token/time budgets with graceful stop
- [ ] Scheduling: support both native scheduled agents/cron (`claude` headless mode) and manual `/run-backlog [n]` kickoff before walking away
- [ ] **Supervised dry-run mode**: first runs execute one item with the human watching, on a sandbox repo, before any unattended overnight run is allowed
- [ ] Parallelism (optimize): independent backlog items run concurrently in separate worktrees up to a configurable limit; dependent chains stay sequential
- [ ] Run journal `.claude/backlog/runs/<date>.md`: per-item timeline, gate results, budget spent, artifacts produced — the raw material for sprint review (format extends the reference's session-log template in `examples/sessions/*.tmp`: state, decisions, blockers, timestamped log)

### 10d — Attended Sprint Mode (human-in-the-loop parallel agent team)

Same machinery as 10c, different supervision model: the human is present as sprint lead / tech lead, a team of agents works in parallel, and blockers escalate to the human in real time instead of parking items. Attended and unattended modes share everything — same specs, same gates, same worktree isolation, same journal — supervision is just a flag.

- [ ] `/sprint [n]` (or `/run-backlog --attended [n]`): dispatch the top n `ready` backlog items to parallel worker agents in isolated worktrees while the human stays in the loop
- [ ] **Escalate, don't block**: in attended mode a stuck agent asks the human (clarify scope, decide trade-off, unblock access) instead of writing a `blocked` diagnosis — decisions land in seconds, not next morning; answers get appended to the item's spec so the knowledge persists
- [ ] Live status board: which agent is on which item, current stage (plan/implement/gates/review), gates passed, questions waiting — human sees the whole team at a glance
- [ ] **Review-as-it-lands**: when an item reaches `needs-review` mid-sprint the human reviews immediately while remaining agents keep working; requested changes re-queue to an agent in the same session — sprint review becomes continuous instead of end-of-run
- [ ] Human steering mid-flight: reprioritize the queue, cancel an item, redirect an agent, or hot-add a spec without stopping the sprint
- [ ] **Single-feature team mode**: for one large feature (rather than many small items), planner decomposes it into parallelizable subtasks → parallel workers implement in worktrees → an integrator agent merges branches, resolves conflicts, and runs the full completion contract on the combined result
- [ ] Attended-mode journal: same run-journal format as 10c, plus a log of human decisions made mid-sprint (these feed the retro and future spec templates)

### 10e — Sprint Review (after unattended runs)

- [ ] `/sprint-review` — morning report aggregating the run journal + the `<date>-DECISIONS.md` file: shipped items with PR links + evidence (verify reports, eval scores, screenshots for UI work), blocked items with diagnoses and the specific human decision needed, budget summary; walks the human through pending decisions one by one and writes answers back into the specs
- [ ] Review workflow: human approves/requests-changes per PR; `requests-changes` feedback is appended to the item's spec and the item returns to `ready` for the next run
- [ ] Retro hook: after each sprint review, run `/learn` over the run journal — recurring failure patterns become learned skills, chronic gate failures become spec-template improvements (feeds Phase 4)
- [ ] Metrics over time: throughput (items/run), first-pass gate rate, blocked rate, budget per item — to tune specs, tiers, and parallelism

---

## Suggested build order (dependency-driven)

1. Phase 0 + Phase 1 (nothing else works without detection)
2. Phase 1b manifest + `/init-harness` (the scaling knob everything downstream reads)
3. Phase 2 hooks + `/verify` (immediate daily value; also the completion gate for Phase 10)
4. Phase 6 rules + Phase 7 core skills
5. Phase 3 agents + Phase 5 remaining commands (`/eval` is a Phase 10 prerequisite)
6. Phase 4 memory/learning
7. Phase 10 SDLC layer: 10a/10b specs+backlog first (useful even with manual execution), then **10d attended sprint mode** (natural stepping stone — same machinery with the human watching), then 10c unattended runner behind the supervised dry-run gate, then 10e sprint review
8. Phase 8 extras, Phase 9 validation throughout — Phase 9 must pass before the first unattended overnight run

---

## Appendix — Reuse map against `.local/everything-claude-code`

Legend: **PORT** = take nearly as-is · **ADAPT** = take structure/ideas, make profile/manifest-aware · **NEW** = no ancestor, built from scratch.

| Plan item | Reference asset | Mode |
|---|---|---|
| Phase 0 plugin packaging | `.claude-plugin/plugin.json`, `marketplace.json` | PORT |
| Phase 0 install/sync script | README manual-install steps, WORLDFLOWAI.md symlink layout, `scripts/setup-package-manager.js` | ADAPT |
| Phase 1 shared script lib | `scripts/lib/utils.js` | PORT |
| Phase 1 detection layer | `scripts/lib/package-manager.js` (priority-chain pattern, PM slice only) | ADAPT (generalize to full toolchain) |
| Phase 1 `/profile` | `commands/setup-pm.md` (precedent) | ADAPT |
| Phase 1b manifest + rigor tiers | `examples/CLAUDE.md`, `skills/project-guidelines-example` (closest: static per-project templates) | NEW (concept), ADAPT (content) |
| Phase 1b `/init-harness` | — | NEW |
| Phase 1b setup/architecture docs scaffolding | `agents/doc-updater.md` README template, `commands/update-docs.md` (single-source-of-truth idea) | ADAPT |
| Phase 1b `dev.sh` / `dev.ps1` generation | — | NEW |
| Phase 1b `agents-config.json` (per-agent model/effort) | `agents/*.md` frontmatter `model:` field + `rules/performance.md` model-selection tiers (static ideas) | ADAPT (make per-repo config) |
| Phase 2 format/typecheck/debug-artifact hooks | `hooks/hooks.json` PostToolUse (prettier, tsc, console.log) | ADAPT (de-hardcode via profile) |
| Phase 2 dev-server + doc-file blockers | `hooks/hooks.json` PreToolUse (tmux block, .md block) | ADAPT |
| Phase 2 Stop audit, PR-URL capture | `hooks/hooks.json` Stop + PostToolUse(Bash) | ADAPT |
| Phase 2 session/compaction hooks | `scripts/hooks/{session-start,session-end,pre-compact}.js` | PORT |
| Phase 2 strategic-compact suggester | `scripts/hooks/suggest-compact.js`, `skills/strategic-compact` | PORT |
| Phase 3 nine agents | `agents/*.md` (all nine) | ADAPT (strip stack examples → skills, consume profile) |
| Phase 3 `explorer` agent | `contexts/research.md` (closest) | NEW |
| Phase 4 session persistence | session hooks + `examples/sessions/*.tmp` template | PORT |
| Phase 4 `/learn` + continuous learning | `commands/learn.md`, `skills/continuous-learning`, `scripts/hooks/evaluate-session.js` | PORT |
| Phase 4 learned-skill dedupe/index, native-memory split | — | NEW |
| Phase 5 commands (13 of 15) | `commands/*.md` (plan, tdd, verify, code-review, checkpoint, eval, learn, orchestrate, build-fix, refactor-clean, test-coverage, update-docs, update-codemaps) | ADAPT |
| Phase 5 `/profile`, `/init-harness` | — | NEW |
| Phase 6 rule content | `rules/*.md` (all eight) | ADAPT (restructure into core + tiers) |
| Phase 6 manifest-driven tier selection | — | NEW |
| Phase 7 core skills | `skills/{verification-loop,tdd-workflow,eval-harness,security-review,coding-standards,strategic-compact,project-guidelines-example}` | PORT/ADAPT |
| Phase 7 `js-ts-patterns` | `skills/{backend-patterns,frontend-patterns}` (salvaged) | ADAPT |
| Phase 7 python/go/rust pattern packs | — (`skills/clickhouse-io` optional import if ever needed) | NEW |
| Phase 8 contexts, statusline, MCP catalog | `contexts/*.md`, `examples/statusline.json`, `mcp-configs/mcp-servers.json` | PORT |
| Phase 8 permission allowlist | — | NEW |
| Phase 9 test harness | `tests/run-all.js`, `tests/lib/*.test.js`, `tests/hooks/hooks.test.js` | ADAPT (extend with fixture projects) |
| 10a feature spec + completion contract | `skills/eval-harness`, `commands/eval.md` (`.claude/evals/` capability+regression evals, pass@k) | ADAPT (spec wraps evals) |
| 10a DoR gate, `/feature define` | — | NEW |
| 10b backlog store + `/backlog` | `.claude/checkpoints.log` pattern (repo-local state precedent) | NEW (mostly) |
| 10c per-item loop + handoffs | `commands/orchestrate.md` (agent chains + HANDOFF doc format) | ADAPT |
| 10c gates inside the loop | `commands/verify.md`, `skills/verification-loop`, reviewer agents | PORT (composed) |
| 10c worktree parallelism | Reference guides topic ("Parallelization: git worktrees, cascade method") — idea only, no code | NEW (impl) |
| 10c `run-backlog.js` runner + runner lib | `scripts/lib/utils.js` (foundation), reference's zero-dep Node script style + fail-open conventions | NEW (impl on ported foundation) |
| 10c scheduling, budgets, failure protocol, guardrails, dry-run | — | NEW |
| 10d attended sprint mode (`/sprint`, escalation, status board, single-feature team) | `commands/orchestrate.md` parallel phase + `rules/agents.md` parallel-execution guidance (ideas only) | NEW (impl) |
| 10e run journal | `examples/sessions/*.tmp` session-log format | ADAPT |
| 10e retro loop | `/learn` + continuous-learning | PORT (rewired to run journal) |
| 10e `/sprint-review`, metrics | — (metrics vocabulary from eval-harness pass@k) | NEW |

Deliberately **not** carried over: handoff-docs-as-only-orchestration (superseded where native subagent/workflow tooling exists — kept only as audit artifact format), stale model-selection advice in `rules/performance.md`, stack-specific checklists baked into agents (move to per-language skills), `WORLDFLOWAI.md`-style per-project quickstart docs (superseded by the Phase 1b manifest).
