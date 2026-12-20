#!/usr/bin/env node
/**
 * Verification gates for the unattended supervisor.
 *
 * The gate COMMANDS always come from the detected profile
 * (.claude/project-profile.json) — never hardcoded here, so a toolchain change
 * is picked up by /profile rather than by editing the harness.
 *
 * Ordering is deliberate and cheapest-signal-first: typecheck fails in seconds
 * and explains itself, lint next, the suite last. A red typecheck makes the
 * suite's output noise, so we stop at the first failure by default.
 *
 * Zero-dep. Never throws — a gate that cannot run is reported as a failure with
 * its reason, because "the gate did not run" must never read as "the gate passed".
 */
'use strict';

const path = require('path');
const u = require('../../lib/utils');

/** Cheapest signal first; a failure here makes every later gate's output noise. */
const GATE_ORDER = ['typecheck', 'lint', 'test'];

/** Gates take far longer than utils' 60s default — a full suite is minutes. */
const DEFAULT_GATE_TIMEOUT_MS = 30 * 60 * 1000;

/** How much of a failing gate's output to keep. Enough to diagnose, not a transcript. */
const TAIL_LINES = 60;

function profileCommands(repoDir) {
  const profile = u.readJson(path.join(u.claudeDir(repoDir), 'project-profile.json'));
  return (profile && profile.profile && profile.profile.commands) || {};
}

function tail(text, lines = TAIL_LINES) {
  return String(text || '').split('\n').slice(-lines).join('\n');
}

/**
 * Run the profile's gates in order.
 *
 * opts: { only?: string[], stopOnFirstFailure?: boolean, timeoutMs?: number }
 * @returns {{ok: boolean, results: Array<{name, cmd, ok, skipped, tail}>, failed: string[]}}
 */
function runGates(repoDir, opts = {}) {
  const {
    only = GATE_ORDER,
    stopOnFirstFailure = true,
    timeoutMs = DEFAULT_GATE_TIMEOUT_MS,
  } = opts;

  const commands = profileCommands(repoDir);
  const results = [];
  let ok = true;

  for (const name of GATE_ORDER) {
    if (!only.includes(name)) continue;
    const cmd = commands[name];
    if (!cmd) {
      // A gate the profile does not define is genuinely absent (this repo has no
      // lint script, for instance) — not a silent pass, but not a failure.
      results.push({ name, cmd: null, ok: true, skipped: true, tail: 'not defined by the profile' });
      continue;
    }
    // CI=true keeps watch-mode runners from hanging the supervisor forever.
    const res = u.run(cmd, { cwd: repoDir, timeout: timeoutMs, env: { ...process.env, CI: 'true' } });
    results.push({ name, cmd, ok: res.ok, skipped: false, tail: res.ok ? '' : tail(res.output) });
    if (!res.ok) {
      ok = false;
      if (stopOnFirstFailure) break;
    }
  }

  return { ok, results, failed: results.filter((r) => !r.ok).map((r) => r.name) };
}

/**
 * Per-ecosystem install recipes, keyed by the package manager detect.js
 * reports. `files` are the manifests/lockfiles whose change means the merged
 * tree's dependencies are no longer what is on disk. `frozen` is tried first
 * (reproducible); `loose` is the fallback for a lockfile the merge itself
 * rewrote, which can legitimately disagree with the manifest until regenerated.
 * Ecosystems whose build tool fetches on demand (maven/gradle) need no entry.
 */
const INSTALLERS = {
  js: {
    files: /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/,
    marker: 'package.json',
    // No lockfile and no declared dependencies -> nothing to install; installing
    // anyway only mints an untracked lockfile.
    needed: (cwd) => ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb', 'bun.lock'].some((f) => u.exists(path.join(cwd, f)))
      || (() => { const p = u.readJson(path.join(cwd, 'package.json')) || {}; return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((k) => p[k] && Object.keys(p[k]).length); })(),
    cmds: {
      pnpm: ['pnpm install --frozen-lockfile', 'pnpm install'],
      npm: ['npm ci', 'npm install'],
      yarn: ['yarn install --frozen-lockfile', 'yarn install'],
      bun: ['bun install --frozen-lockfile', 'bun install'],
    },
  },
  python: {
    files: /(^|\/)(pyproject\.toml|uv\.lock|poetry\.lock|Pipfile(\.lock)?)$/,
    marker: null,
    cmds: {
      uv: ['uv sync --frozen', 'uv sync'],
      poetry: ['poetry install --no-interaction'],
      pipenv: ['pipenv install --dev --deploy', 'pipenv install --dev'],
      // plain pip: no project-local environment to install into safely — skipped.
    },
  },
  go: { files: /(^|\/)go\.(mod|sum)$/, marker: 'go.mod', cmds: { go: ['go mod download'] } },
  rust: { files: /(^|\/)Cargo\.(toml|lock)$/, marker: 'Cargo.toml', cmds: { cargo: ['cargo fetch'] } },
  php: { files: /(^|\/)composer\.(json|lock)$/, marker: 'composer.json', cmds: { composer: ['composer install --no-interaction'] } },
  ruby: { files: /(^|\/)Gemfile(\.lock)?$/, marker: 'Gemfile', cmds: { bundler: ['bundle install'] } },
};

/** go/rust are detected as languages, not package managers — map them in. */
function managersFrom(profile) {
  const p = (profile && profile.profile) || {};
  const managers = { ...(p.packageManagers || {}) };
  const langs = p.languages || [];
  if (langs.includes('go')) managers.go = managers.go || 'go';
  if (langs.includes('rust')) managers.rust = managers.rust || 'cargo';
  return managers;
}

/**
 * Install dependencies for every package whose manifest or lockfile the merge
 * changed, in whatever ecosystem the profile detected.
 *
 * Learned the hard way in production: an item added a JS package, and the
 * base worktree's dependencies predated the merge — so typecheck failed with
 * "cannot find module" and dozens of test files went red. That reads exactly
 * like a catastrophic regression and is really a missing install. Gates run on
 * the merged tree, so the merged tree's dependencies must be on disk first.
 *
 * @param changedFiles paths the merge touched, repo-relative
 * @returns {Array<{dir, cmd, ok, tail}>} one entry per install actually run
 */
function syncDependencies(repoDir, changedFiles, opts = {}) {
  const profile = u.readJson(path.join(u.claudeDir(repoDir), 'project-profile.json'));
  const managers = managersFrom(profile);
  const timeout = opts.timeoutMs || 10 * 60 * 1000;
  const results = [];

  for (const [eco, recipe] of Object.entries(INSTALLERS)) {
    const pm = managers[eco];
    const cmds = pm && recipe.cmds[pm];
    if (!cmds) continue;
    const dirs = new Set();
    for (const f of changedFiles || []) if (recipe.files.test(f)) dirs.add(path.dirname(f));
    for (const dir of dirs) {
      const cwd = path.join(repoDir, dir);
      if (recipe.marker && !u.exists(path.join(cwd, recipe.marker))) continue;
      if (recipe.needed && !recipe.needed(cwd)) continue;
      let res = null, used = null;
      for (const cmd of cmds) {
        used = cmd;
        res = u.run(cmd, { cwd, timeout, env: { ...process.env, CI: 'true' } });
        if (res.ok) break;
      }
      results.push({ dir, cmd: used, ok: res.ok, tail: res.ok ? '' : tail(res.output) });
    }
  }
  return results;
}

/** One-line-per-gate summary for a journal entry. */
function summarize(gateResult) {
  return gateResult.results
    .map((r) => `${r.name}: ${r.skipped ? 'n/a' : r.ok ? 'pass' : 'FAIL'}`)
    .join(', ');
}

module.exports = { runGates, syncDependencies, summarize, profileCommands, GATE_ORDER, INSTALLERS };
