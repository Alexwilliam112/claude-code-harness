#!/usr/bin/env node
/**
 * End-to-end test of the single sprint runner, with a FAKE `claude` binary.
 *
 * The harness is copied into a throwaway repo (main only, no dev, an `origin`
 * bare remote), two backlog items are created — 002 depending on 001, and 001
 * still a `draft` — and the real supervise.js is launched with
 * `--only 001,002 --concurrency 2`. The fake claude commits a file in its
 * worktree and writes a completed result, so the run exercises every stage
 * without spending a token:
 *
 *   base branch created from main and pushed · scoped draft ratified ·
 *   builder spawned by pid · dependency order respected · items merged
 *   --no-ff into dev with gates run on the merged tree · specs flipped to
 *   done with the merge commit recorded · dev pushed · report written ·
 *   runner exits 0 (drained) · main untouched.
 *
 * Plus unit checks for the runner's control helpers (args, base-branch
 * guards, sprint id handling).
 *
 * Zero-dep: `node sprint-e2e.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, spawnSync } = require('child_process');

const HARNESS_SRC = path.resolve(__dirname, '../..'); // .claude/harness
const supervise = require('../supervise');

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; process.stdout.write(`  ok  ${name}\n`); }
  catch (err) { failures.push({ name, err }); process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`); }
}
function sh(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }

function spec(id, title, status, deps = []) {
  return `---
id: "${id}"
title: ${title}
status: ${status}
priority: 1
depends_on: [${deps.map((d) => `"${d}"`).join(', ')}]
attempts: 0
pr_url: null
---

## Story
As a tester I want ${title}.

## Scope
- add item-${id}.txt

## Acceptance criteria
- [ ] item-${id}.txt exists
`;
}

/** A fake claude: commits a file named after its branch, writes the result file, emits a result event. */
const FAKE_CLAUDE = `#!/usr/bin/env node
const { execSync } = require('child_process');
const fs = require('fs');
const branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
const id = branch.replace(/^harness\\//, '');
fs.writeFileSync('item-' + id + '.txt', 'built by fake claude\\n');
execSync('git add item-' + id + '.txt && git -c user.email=f@f.f -c user.name=fake commit -qm "feat(' + id + '): build item"');
fs.writeFileSync('.claude-harness-result.json', JSON.stringify({ status: 'completed', summary: 'fake build of ' + id, pr_url: null }));
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.05, num_turns: 3, result: 'done' }) + '\\n');
`;

function makeSprintRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sprint-e2e-'));
  const remote = path.join(root, 'origin.git');
  const dir = path.join(root, 'repo');
  sh(`git init -q --bare -b main ${JSON.stringify(remote)}`, root);
  fs.mkdirSync(dir);
  sh('git init -q -b main', dir);
  sh('git config user.email t@t.t && git config user.name t', dir);
  sh(`git remote add origin ${JSON.stringify(remote)}`, dir);

  fs.cpSync(HARNESS_SRC, path.join(dir, '.claude', 'harness'), {
    recursive: true,
    filter: (src) => !src.endsWith('.test.js'),
  });
  const bin = path.join(root, 'fake-claude.js');
  fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, '.claude', 'runner.json'), JSON.stringify({
    base_branch: 'dev', concurrency: 2, max_items: 5, max_attempts: 1,
    per_item_timeout_minutes: 2, watchdog_grace_seconds: 2, narrate: false,
    claude_bin: bin, worktree_root: path.join(root, 'wt'),
  }));
  // A gate that runs on the merged tree (it must execute, and pass, before `done`).
  fs.writeFileSync(path.join(dir, '.claude', 'profile-overrides.json'), JSON.stringify({ commands: { test: 'node -e "process.exit(0)"' } }));
  const bl = path.join(dir, '.claude', 'backlog');
  fs.mkdirSync(path.join(bl, 'runs'), { recursive: true });
  fs.writeFileSync(path.join(bl, '001-first.md'), spec('001', 'first', 'draft'));
  fs.writeFileSync(path.join(bl, '002-second.md'), spec('002', 'second', 'ready', ['001']));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.claude/backlog/runs/.*\n.claude/backlog/runs/*.log\n.claude-harness-result.json\n');
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture\n');
  sh('git add -A && git commit -qm init && git push -q -u origin main', dir);
  return { root, dir, remote };
}

async function main() {
  process.stdout.write('\nsupervise.js — control helpers\n');

  await test('unknown flags are rejected, never run', async () => {
    const a = supervise.parseArgs(['--onyl', '1']);
    assert.deepStrictEqual(a.unknown, ['--onyl', '1']);
    const b = supervise.parseArgs(['--only', '7, 008', '--concurrency', '3']);
    assert.deepStrictEqual(b.unknown, []);
    assert.deepStrictEqual(b.only, ['7', '8'], 'ids are normalised');
    assert.strictEqual(b.concurrency, 3);
  });

  await test('a keepalive restart resumes the sprint; a new launch resets it', async () => {
    const s = { sprintId: 'A', escalated: ['1'], decisions: { 1: 2 }, shipped: ['2'], spentUsd: 4, integrationFailures: {}, cycles: 9 };
    assert.strictEqual(supervise.beginSprint(s, 'A'), s, 'same sprint id keeps state');
    const fresh = supervise.beginSprint(s, 'B');
    assert.deepStrictEqual([fresh.escalated, fresh.shipped, fresh.spentUsd], [[], [], 0]);
  });

  await test('the default branch is refused as base', async () => {
    const { dir } = makeSprintRepo();
    const r = supervise.ensureBaseBranch({ base_branch: 'main' }, dir);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /default branch/);
  });

  await test('a dirty tree is refused rather than carried into a merge', async () => {
    const { dir } = makeSprintRepo();
    fs.appendFileSync(path.join(dir, 'README.md'), 'uncommitted\n');
    const r = supervise.ensureBaseBranch({ base_branch: 'dev' }, dir);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /uncommitted/);
    assert.strictEqual(sh('git rev-parse --abbrev-ref HEAD', dir), 'main', 'checkout must not move');
  });

  process.stdout.write('\nsupervise.js — a whole sprint, end to end (fake claude)\n');

  await test('scope + parallelism in, merged and pushed dev out', async () => {
    const { dir, remote } = makeSprintRepo();
    const mainBefore = sh('git rev-parse main', dir);
    const res = spawnSync(process.execPath,
      [path.join(dir, '.claude/harness/runner/supervise.js'), '--only', '001,002', '--concurrency', '2', '--poll', '1'],
      { cwd: dir, encoding: 'utf8', timeout: 180000, env: { ...process.env, HARNESS_SPRINT_ID: 'e2e' } });
    const out = `${res.stdout}\n${res.stderr}`;
    assert.strictEqual(res.status, 0, `runner exit ${res.status}\n${out.slice(-2500)}`);

    assert.strictEqual(sh('git rev-parse main', dir), mainBefore, 'main must be untouched');
    assert.strictEqual(sh('git rev-parse --abbrev-ref HEAD', dir), 'dev');
    assert.ok(fs.existsSync(path.join(dir, 'item-1.txt')) && fs.existsSync(path.join(dir, 'item-2.txt')), `both items merged into dev\n${out.slice(-3000)}`);
    const merges = sh('git log --merges --pretty=%s dev', dir);
    // git log is newest first: the dependent (2) must be merged AFTER its dependency (1).
    assert.match(merges, /^merge: item 2 [\s\S]*\nmerge: item 1 /, `dependency merged before its dependent:\n${merges}`);

    const done = fs.readdirSync(path.join(dir, '.claude/backlog/completed'));
    assert.deepStrictEqual(done.sort(), ['001-first.md', '002-second.md'], 'both specs filed as done');
    const spec1 = fs.readFileSync(path.join(dir, '.claude/backlog/completed/001-first.md'), 'utf8');
    assert.match(spec1, /status: done/);
    assert.match(spec1, /commit: "?[0-9a-f]{40}/, 'merge commit recorded for the close guard');
    assert.match(sh('git log --pretty=%B dev', dir), /ratify items 1 to ready/, 'scoped draft ratified with an actor-named commit');

    assert.strictEqual(sh('git rev-parse dev', dir), sh(`git --git-dir=${JSON.stringify(remote)} rev-parse dev`, dir), 'dev pushed to origin');
    const report = fs.readdirSync(path.join(dir, '.claude/backlog/runs')).find((f) => f.endsWith('-sprint.md'));
    assert.ok(report, 'sprint report written');
    const text = fs.readFileSync(path.join(dir, '.claude/backlog/runs', report), 'utf8');
    assert.match(text, /## Shipped[^\n]*\(2\)/);
    assert.match(text, /spent: \$0\.10/, 'builder spend folded into the sprint total');
    const journal = fs.readFileSync(path.join(dir, '.claude/backlog/runs', fs.readdirSync(path.join(dir, '.claude/backlog/runs')).find((f) => f.endsWith('-run.md'))), 'utf8');
    assert.ok(!/integrated dependency branches/.test(journal),
      'a dependent must be cut from base AFTER its dependency was merged, never by merging the sibling branch');
  });

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const f of failures) process.stdout.write(`\n${f.name}:\n${f.err.stack}\n`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
