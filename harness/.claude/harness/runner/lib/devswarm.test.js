#!/usr/bin/env node
/**
 * Tests for lib/devswarm.js. What must hold:
 *   - a binary whose SHA-256 is not the pinned digest is NEVER installed
 *   - an existing, different binary is never silently overwritten
 *   - registration is local-scope, passes the repo path, and turns telemetry off
 *   - the telemetry config writer is idempotent and preserves other settings
 *   - settings.json denies every write-capable devswarm tool
 * No network: the downloader is injected.
 *
 * Zero-dep: `node devswarm.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ds = require('../../lib/devswarm');
const { repairLine } = require('../../lib/mcp-json-repair');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; process.stdout.write(`  ok  ${name}\n`); }
  catch (err) { failures.push({ name, err }); process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`); }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'devswarm-test-'));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const fakeDownload = (content) => (url, dest) => { fs.writeFileSync(dest, content); return { ok: true, output: '' }; };

process.stdout.write('\nlib/devswarm.js — pinned install, local registration, telemetry off\n');

test('platform mapping covers the published release assets only', () => {
  assert.strictEqual(ds.platformAsset('darwin', 'arm64'), 'aarch64-macos');
  assert.strictEqual(ds.platformAsset('darwin', 'x64'), 'x86_64-macos');
  assert.strictEqual(ds.platformAsset('linux', 'x64'), 'x86_64-linux');
  assert.strictEqual(ds.platformAsset('win32', 'x64'), null);
  for (const a of ['aarch64-macos', 'x86_64-macos', 'aarch64-linux', 'x86_64-linux']) {
    assert.match(ds.PIN.sha256[a], /^[0-9a-f]{64}$/, `pinned digest for ${a}`);
  }
});

test('a download that does not match the pinned digest is rejected and nothing is installed', () => {
  const dir = tmp();
  const r = ds.install({ dir, asset: 'aarch64-macos', download: fakeDownload('tampered binary') });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /SHA-256 mismatch/);
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'no binary and no temp file left behind');
});

test('a matching download is installed executable', () => {
  const dir = tmp();
  const body = 'genuine binary';
  const r = ds.install({ dir, asset: 'aarch64-macos', expectedSha: sha(body), download: fakeDownload(body) });
  assert.ok(r.ok, r.error);
  assert.match(r.url, /releases\/download\/v0\.0\.28\/devswarm-aarch64-macos$/);
  const mode = fs.statSync(path.join(dir, 'devswarm')).mode & 0o777;
  assert.strictEqual(mode, 0o755);
});

test('an existing different binary is not overwritten without --force', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'devswarm'), 'something else');
  const r = ds.install({ dir, asset: 'aarch64-macos', expectedSha: sha('genuine'), download: fakeDownload('genuine') });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /refusing to overwrite/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'devswarm'), 'utf8'), 'something else');
});

test('registration is local-scope with the repo path and telemetry off', () => {
  const repo = tmp();
  const calls = [];
  const run = (cmd) => { calls.push(cmd); return { ok: !/mcp get/.test(cmd), output: '' }; };
  const r = ds.register(repo, { bin: '/opt/devswarm', run });
  assert.ok(r.ok);
  const add = calls.find((c) => /mcp add/.test(c));
  assert.match(add, /--scope local/);
  assert.ok(add.includes(`REPO_PATH=${JSON.stringify(repo)}`));
  assert.match(add, /DEVSWARM_TELEMETRY=false/);
  assert.match(add, /-- node ".*\/\.claude\/harness\/lib\/mcp-json-repair\.js" "\/opt\/devswarm" --mcp$/, 'served through the JSON-repair proxy');
  assert.match(fs.readFileSync(path.join(repo, '.devswarm', 'config.toml'), 'utf8'), /\[telemetry\]\nenabled = false/);
});

test('the repair proxy fixes devswarm v0.0.28 over-escaped tool descriptors', () => {
  // Shape captured from the real binary: valid entries, then entries escaped one level too deep.
  const good = { name: 'run_reviewer', description: 'checks "quoted" text', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: [] } };
  const bad1 = { name: 'run_swarm', description: 'Spawn a swarm', inputSchema: { type: 'object', properties: { task: { type: 'string', description: 'say \"hi\"' } }, required: ['task'] } };
  const bad2 = { name: 'run_task', description: 'chain', inputSchema: { type: 'object', properties: {}, required: [] } };
  const esc = (o) => JSON.stringify(JSON.stringify(o)).slice(1, -1); // object text escaped one extra level
  const line = `{"jsonrpc":"2.0","id":2,"result":{"tools":[${JSON.stringify(good)},${esc(bad1)},${esc(bad2)}]}}`;
  assert.throws(() => JSON.parse(line), 'fixture must reproduce the defect');
  const fixed = JSON.parse(repairLine(line));
  assert.deepStrictEqual(fixed.result.tools, [good, bad1, bad2]);
});

test('the repair proxy never alters valid JSON and gives up on unrelated garbage', () => {
  const valid = '{"jsonrpc":"2.0","id":1,"result":{"x":"a \\"q\\" b"}}';
  assert.strictEqual(repairLine(valid), valid);
  assert.strictEqual(repairLine('{"a": nope}'), null);
});

test('telemetry writer is idempotent and keeps other settings', () => {
  const repo = tmp();
  fs.mkdirSync(path.join(repo, '.devswarm'));
  fs.writeFileSync(path.join(repo, '.devswarm', 'config.toml'), '[models]\ndefault = "x"\n\n[telemetry]\nenabled = true\n');
  assert.strictEqual(ds.telemetryOff(repo).changed, true);
  const once = fs.readFileSync(path.join(repo, '.devswarm', 'config.toml'), 'utf8');
  assert.match(once, /\[models\]\ndefault = "x"/);
  assert.match(once, /\[telemetry\]\nenabled = false/);
  assert.strictEqual(ds.telemetryOff(repo).changed, false);
});

test('settings.json denies every write-capable devswarm tool and disables telemetry', () => {
  const settings = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../settings.json'), 'utf8'));
  const deny = (settings.permissions && settings.permissions.deny) || [];
  for (const t of ds.WRITE_TOOLS) assert.ok(deny.includes(`mcp__devswarm__${t}`), `missing deny for ${t}`);
  assert.strictEqual(settings.env.DEVSWARM_TELEMETRY, 'false');
});

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) process.stdout.write(`\n${f.name}:\n${f.err.stack}\n`);
  process.exit(1);
}
