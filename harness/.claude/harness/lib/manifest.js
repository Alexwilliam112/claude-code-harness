#!/usr/bin/env node
/**
 * Readers for the repo-specific harness config trio:
 *   .claude/ARCHITECTURE.md    what the project IS (type, stack, rigor tier)
 *   .claude/agents-config.json per-agent model & effort tuning
 *   .claude/runner.json        sprint runner settings
 *
 * All readers fail-open and return sensible defaults so the harness works
 * (at "standard" rigor) even before /init-harness has been run.
 */
'use strict';

const path = require('path');
const u = require('./utils');

const RIGOR_TIERS = ['lean', 'standard', 'full'];

/** Load ARCHITECTURE.md -> { exists, meta, body }. meta from YAML frontmatter. */
function loadManifest(dir) {
  const file = path.join(u.claudeDir(dir), 'ARCHITECTURE.md');
  const content = u.readFile(file);
  if (content == null) return { exists: false, meta: {}, body: '', file };
  const { meta, body } = u.frontmatter(content);
  return { exists: true, meta, body, file };
}

/** Effective rigor tier: manifest value if valid, else "standard". */
function rigor(dir) {
  const { meta } = loadManifest(dir);
  return RIGOR_TIERS.includes(meta.rigor) ? meta.rigor : 'standard';
}

/** One-paragraph manifest summary for context injection. */
function manifestSummary(dir) {
  const m = loadManifest(dir);
  if (!m.exists) return null;
  const parts = [];
  if (m.meta.project_type) parts.push(`type=${m.meta.project_type}`);
  parts.push(`rigor=${rigor(dir)}`);
  if (m.meta.criticality) parts.push(`criticality=${m.meta.criticality}`);
  if (m.meta.architecture_style) parts.push(`architecture=${m.meta.architecture_style}`);
  if (m.meta.stack && typeof m.meta.stack === 'object') {
    const stack = Object.entries(m.meta.stack).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(' ');
    if (stack) parts.push(`stack[${stack}]`);
  }
  return parts.join(' | ');
}

const AGENTS_CONFIG_DEFAULTS = {
  schema_version: 1,
  defaults: { model: 'inherit', effort: 'medium' },
  agents: {},
};

function loadAgentsConfig(dir) {
  const cfg = u.readJson(path.join(u.claudeDir(dir), 'agents-config.json'));
  if (!cfg) return AGENTS_CONFIG_DEFAULTS;
  return {
    ...AGENTS_CONFIG_DEFAULTS,
    ...cfg,
    defaults: { ...AGENTS_CONFIG_DEFAULTS.defaults, ...(cfg.defaults || {}) },
    agents: cfg.agents || {},
  };
}

/** Resolved {model, effort} for one agent name. */
function agentSettings(name, dir) {
  const cfg = loadAgentsConfig(dir);
  return { ...cfg.defaults, ...(cfg.agents[name] || {}) };
}

const RUNNER_DEFAULTS = {
  schema_version: 1,
  concurrency: 2,
  max_items: 5,
  per_item_timeout_minutes: 30,
  per_item_max_turns: 100,
  max_attempts: 2,
  // Token discipline: sprint sessions run on a fixed, deliberate tier —
  // never silently on the user's (possibly most-expensive) session default.
  // Per-item override via spec frontmatter `model_tier` (e.g. "opus high").
  // Model policy: never haiku; implementation work is substantive -> opus.
  model: 'claude-opus-5-5',
  effort: 'medium',
  run_budget_usd: null,               // hard ceiling per run; null = no cap
  // Resilience:
  rate_limit_sleep_minutes: 60,       // backoff on provider rate limit (attempt not consumed)
  circuit_breaker_threshold: 3,       // consecutive hard failures before cooldown
  circuit_breaker_sleep_minutes: 15,
  watchdog_grace_seconds: 90,         // result-file written -> grace before terminating lingering session
  narrate: true,                      // live one-line-per-tool-call narration
  // The integration branch every item is built on, merged into and pushed.
  // Never the default branch; 'auto' = 'dev' (created from the default branch).
  base_branch: 'dev',
  worktree_root: 'auto',
  claude_bin: 'claude',
  create_pr: false,                   // items are merged into base_branch by the runner, not via PR
  sprint_budget_usd: null,            // hard ceiling for a whole sprint (builder + decide/repair sessions)
  decision_model: null,               // decide/conflict/repair sessions; null = model
  decision_effort: 'high',
  allowed_tools: [
    'Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'TodoWrite', 'Task', 'Agent',
    'WebSearch', 'WebFetch',
    'Bash(git *)', 'Bash(gh pr *)', 'Bash(node *)', 'Bash(npm *)', 'Bash(npx *)',
    'Bash(pnpm *)', 'Bash(yarn *)', 'Bash(bun *)', 'Bash(bunx *)',
    'Bash(python *)', 'Bash(pytest*)', 'Bash(uv *)', 'Bash(poetry *)',
    'Bash(go *)', 'Bash(gofmt *)', 'Bash(cargo *)', 'Bash(rustfmt *)',
    'Bash(make *)', 'Bash(just *)', 'Bash(composer *)', 'Bash(bundle *)',
    'Bash(ls*)', 'Bash(cat *)', 'Bash(mkdir *)', 'Bash(cp *)', 'Bash(mv *)',
    'Bash(graphify query *)', 'Bash(graphify path *)', 'Bash(graphify explain *)',
  ],
};

function loadRunnerConfig(dir) {
  const cfg = u.readJson(path.join(u.claudeDir(dir), 'runner.json'));
  return { ...RUNNER_DEFAULTS, ...(cfg || {}) };
}

/** The integration branch: runner.json base_branch, with 'auto'/unset meaning 'dev'. */
function resolveBaseBranch(dir, cfg = loadRunnerConfig(dir)) {
  const b = cfg && cfg.base_branch;
  return !b || b === 'auto' ? 'dev' : b;
}

module.exports = {
  RIGOR_TIERS,
  loadManifest, rigor, manifestSummary,
  loadAgentsConfig, agentSettings,
  loadRunnerConfig, resolveBaseBranch, RUNNER_DEFAULTS,
};
