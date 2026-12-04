#!/usr/bin/env node
/**
 * Tests for lib/graph.js — the graphify wrapper.
 *
 * The property that matters is the PRIVACY CONTRACT: every graphify process
 * the harness starts must run code-only with GRAPHIFY_BACKEND=none (unless a
 * repo explicitly configures a backend) and with query logging disabled —
 * otherwise graphify picks an LLM provider from whatever API key is in the
 * environment. A fake `graphify` on PATH records the argv and env it was given.
 *
 * Zero-dep: `node graph.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const graph = require('../../lib/graph');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; process.stdout.write(`  ok  ${name}\n`); }
  catch (err) { failures.push({ name, err }); process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`); }
}

const FAKE = `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(process.env.FAKE_GRAPHIFY_LOG, JSON.stringify({ argv: process.argv.slice(2), backend: process.env.GRAPHIFY_BACKEND, qlog: process.env.GRAPHIFY_QUERY_LOG_DISABLE, apiKey: process.env.ANTHROPIC_API_KEY }));
const prev = fs.existsSync(process.env.FAKE_GRAPHIFY_LOG + '.all') ? JSON.parse(fs.readFileSync(process.env.FAKE_GRAPHIFY_LOG + '.all', 'utf8')) : [];
prev.push(process.argv.slice(2));
fs.writeFileSync(process.env.FAKE_GRAPHIFY_LOG + '.all', JSON.stringify(prev));
fs.mkdirSync('graphify-out', { recursive: true });
fs.writeFileSync('graphify-out/graph.json', '{}');
fs.writeFileSync('graphify-out/GRAPH_REPORT.md', '# report');
`;

function setup({ withBin = true, config = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-test-'));
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.mkdirSync(bin);
  execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
  if (withBin) fs.writeFileSync(path.join(bin, 'graphify'), FAKE, { mode: 0o755 });
  if (config) fs.writeFileSync(path.join(repo, '.claude', 'graph.json'), JSON.stringify(config));
  const log = path.join(root, 'call.json');
  return { repo, bin, log };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return fn(); } finally {
    for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

process.stdout.write('\nlib/graph.js — graphify wrapper\n');

test('build runs code-only with every LLM backend disabled, even with an API key present', () => {
  const { repo, bin, log } = setup();
  const res = withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_GRAPHIFY_LOG: log, ANTHROPIC_API_KEY: 'present-in-env' }, () => graph.build(repo));
  assert.ok(res.ok, `build failed: ${res.output}`);
  const calls = JSON.parse(fs.readFileSync(log + '.all', 'utf8'));
  assert.deepStrictEqual(calls, [['extract', '.', '--code-only'], ['cluster-only', '.', '--no-viz']], 'graph build then report pass');
  const call = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.strictEqual(call.backend, 'none', 'GRAPHIFY_BACKEND must be none by default');
  assert.strictEqual(call.qlog, '1', 'query logging must be disabled');
});

test('the harness itself is kept out of the graph via .graphifyignore, preserving user rules', () => {
  const { repo, bin, log } = setup();
  fs.writeFileSync(path.join(repo, '.graphifyignore'), 'vendor/');
  withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_GRAPHIFY_LOG: log }, () => graph.build(repo));
  const lines = fs.readFileSync(path.join(repo, '.graphifyignore'), 'utf8').split('\n');
  for (const l of ['vendor/', '.claude/', 'graphify-out/']) assert.ok(lines.includes(l), `missing ${l}`);
  assert.strictEqual(graph.ensureIgnore(repo), false, 'idempotent');
});

test('an explicitly configured local backend is honoured', () => {
  const { repo, bin, log } = setup({ config: { backend: 'ollama' } });
  withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_GRAPHIFY_LOG: log }, () => graph.build(repo));
  assert.strictEqual(JSON.parse(fs.readFileSync(log, 'utf8')).backend, 'ollama');
});

test('no graphify on PATH degrades to "no graph", never an error', () => {
  const { repo } = setup({ withBin: false });
  const res = withEnv({ PATH: '/usr/bin:/bin' }, () => graph.build(repo));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.skipped, true);
  const s = withEnv({ PATH: '/usr/bin:/bin' }, () => graph.status(repo));
  assert.deepStrictEqual([s.available, s.exists], [false, false]);
  assert.strictEqual(withEnv({ PATH: '/usr/bin:/bin' }, () => graph.promptBlock(repo)), '', 'no prompt block without a graph');
});

test('enabled:false turns the graph off even when graphify is installed', () => {
  const { repo, bin } = setup({ config: { enabled: false } });
  assert.strictEqual(withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => graph.available(repo)), false);
});

test('status reports staleness, and the prompt block points worktrees at the main graph', () => {
  const { repo, bin, log } = setup();
  withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_GRAPHIFY_LOG: log }, () => graph.build(repo));
  const past = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(graph.graphFile(repo), past, past);
  fs.writeFileSync(path.join(repo, 'app.js'), 'module.exports = 1;\n');
  execSync('git add app.js && git -c user.email=t@t -c user.name=t commit -q -m later', { cwd: repo });
  const s = withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => graph.status(repo));
  assert.strictEqual(s.exists, true);
  assert.strictEqual(s.stale, true, 'a commit after the build makes the graph stale');
  const block = withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => graph.promptBlock(repo));
  assert.ok(block.includes(`--graph ${JSON.stringify(graph.graphFile(repo))}`), 'queries must target the main checkout graph');
  assert.match(block, /newer than the graph/);
});

test('backlog-only commits (.claude/) do not make the graph stale', () => {
  const { repo, bin, log } = setup();
  withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_GRAPHIFY_LOG: log }, () => graph.build(repo));
  const past = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(graph.graphFile(repo), past, past);
  fs.mkdirSync(path.join(repo, '.claude', 'backlog'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'backlog', '001-x.md'), 'status: done\n');
  execSync('git add .claude && git -c user.email=t@t -c user.name=t commit -q -m "chore(backlog): close item"', { cwd: repo });
  const s = withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => graph.status(repo));
  assert.strictEqual(s.stale, false, `bookkeeping commit counted as code change (commitsSince=${s.commitsSince})`);
});

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) process.stdout.write(`\n${f.name}:\n${f.err.stack}\n`);
  process.exit(1);
}
