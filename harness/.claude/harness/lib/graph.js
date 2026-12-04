#!/usr/bin/env node
/**
 * Codebase knowledge graph — a thin, fail-open wrapper around graphify
 * (PyPI `graphifyy`, CLI `graphify`; https://github.com/Graphify-Labs/graphify).
 *
 * Why: broad Grep/Read sweeps are the biggest context cost in recon-heavy
 * sessions. A graph built once (tree-sitter AST, local) answers "what connects
 * X to Y", "who calls Z", "what does this subsystem contain" with a scoped
 * subgraph instead of a pile of file dumps.
 *
 * PRIVACY CONTRACT (non-negotiable, enforced here — not left to the caller):
 *   - builds are CODE-ONLY (`graphify extract . --code-only`): parsed locally,
 *     nothing leaves the machine;
 *   - every invocation runs with GRAPHIFY_BACKEND=none unless .claude/graph.json
 *     names a backend explicitly — otherwise graphify auto-selects a provider
 *     from whatever API key happens to be in the environment;
 *   - GRAPHIFY_QUERY_LOG_DISABLE=1, so query text (which can quote code or
 *     data) is not logged to the home directory.
 *
 * Everything is optional: no `graphify` on PATH, or `enabled: false`, and every
 * function degrades to "no graph" — the harness works exactly as before.
 *
 * CLI:  node graph.js status | build | env
 */
'use strict';

const fs = require('fs');
const path = require('path');
const u = require('./utils');

const OUT_DIR = 'graphify-out';
const DEFAULTS = {
  enabled: 'auto',              // auto = use graphify when it is on PATH; false = never
  backend: 'none',              // 'none' = fully local code-only graph; 'ollama' = local semantic pass
  bin: 'graphify',
  build_cmd: 'extract . --code-only',
  build_timeout_minutes: 15,
  refresh_after_merge: true,    // sprint runner rebuilds after each integration (best effort, never a gate)
};

function loadConfig(dir) {
  const cfg = u.readJson(path.join(u.claudeDir(dir), 'graph.json')) || {};
  return { ...DEFAULTS, ...cfg };
}

/** The environment every graphify invocation runs with — the privacy contract lives here. */
function graphEnv(cfg = DEFAULTS, base = process.env) {
  return {
    ...base,
    GRAPHIFY_BACKEND: cfg.backend || 'none',
    GRAPHIFY_QUERY_LOG_DISABLE: '1',
    CI: 'true',
  };
}

function available(dir) {
  const cfg = loadConfig(dir);
  if (cfg.enabled === false || cfg.enabled === 'false') return false;
  return u.commandExists(cfg.bin);
}

function graphFile(dir) { return path.join(dir, OUT_DIR, 'graph.json'); }
function reportFile(dir) { return path.join(dir, OUT_DIR, 'GRAPH_REPORT.md'); }

/**
 * @returns {{available, exists, graphPath, reportPath, builtAt, commitsSince, stale}}
 * `stale` = commits landed after the graph was built (cheap: one git call).
 */
function status(dir = u.projectDir()) {
  const graphPath = graphFile(dir);
  const out = { available: available(dir), exists: u.exists(graphPath), graphPath, reportPath: reportFile(dir), builtAt: null, commitsSince: null, stale: false };
  if (!out.exists) return out;
  const mtime = fs.statSync(graphPath).mtime;
  out.builtAt = mtime.toISOString();
  const r = u.run(`git rev-list --count --since=${Math.floor(mtime.getTime() / 1000)} HEAD`, { cwd: dir });
  if (r.ok) {
    out.commitsSince = parseInt(r.output, 10) || 0;
    out.stale = out.commitsSince > 0;
  }
  return out;
}

/** Build/refresh the graph (incremental via graphify's own cache). Never throws. */
function build(dir = u.projectDir()) {
  const cfg = loadConfig(dir);
  if (!available(dir)) return { ok: false, skipped: true, output: `${cfg.bin} not on PATH or graph disabled` };
  const res = u.run(`${cfg.bin} ${cfg.build_cmd}`, {
    cwd: dir,
    timeout: cfg.build_timeout_minutes * 60000,
    env: graphEnv(cfg),
  });
  return { ok: res.ok && u.exists(graphFile(dir)), skipped: false, output: res.output.split('\n').slice(-15).join('\n') };
}

/**
 * Prompt block for a session working in a worktree: it queries the MAIN
 * checkout's graph (graphify-out/ is gitignored, so a fresh worktree has none).
 */
function promptBlock(dir = u.projectDir()) {
  const s = status(dir);
  if (!s.available || !s.exists) return '';
  const g = JSON.stringify(s.graphPath);
  return `## Codebase graph (orient here BEFORE broad Grep/Read)
A knowledge graph of this repo is built (code-only, local)${s.stale ? ` — ${s.commitsSince} commit(s) newer than the graph, so verify anything recent on disk` : ''}. It answers structure questions with a scoped subgraph instead of file dumps:
- \`graphify query "<question>" --graph ${g}\` — what is relevant to a question
- \`graphify path "<A>" "<B>" --graph ${g}\` — how two things connect
- \`graphify explain "<Symbol>" --graph ${g}\` — one node and its neighbours
Use it to find WHERE to look, then read only those files. The tree on disk stays the truth for exact code.`;
}

module.exports = { loadConfig, graphEnv, available, status, build, promptBlock, graphFile, reportFile, OUT_DIR, DEFAULTS };

if (require.main === module) {
  const dir = u.projectDir();
  const cmd = process.argv[2] || 'status';
  if (cmd === 'status') {
    console.log(JSON.stringify(status(dir), null, 2));
  } else if (cmd === 'build') {
    const r = build(dir);
    console.log(r.output);
    process.exit(r.ok || r.skipped ? 0 : 1);
  } else if (cmd === 'env') {
    const e = graphEnv(loadConfig(dir), {});
    console.log(Object.entries(e).map(([k, v]) => `${k}=${v}`).join(' '));
  } else {
    console.error('usage: node graph.js status | build | env');
    process.exit(2);
  }
}
