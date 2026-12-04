#!/usr/bin/env node
/**
 * Regression test: a dependent item starts with its dependencies' code present.
 *
 * The bug (2026-08-15 run, $95 spent): the pool correctly gates an item until
 * its dependencies reach needs-review, but every worktree is cut from the BASE
 * branch — and a dependency that completed in the same run has its work on a
 * sibling harness/<id> branch that base never received. Six items (050, 052,
 * 053, 057, 058, 059) started against a tree missing the very components their
 * specs were written against. The honest ones reported blocked; the others
 * hand-merged sibling branches, so their diffs silently carried predecessors'
 * work under their own item's name.
 *
 * The fix: the runner merges completed dependency branches into the item's
 * branch before the session starts, tells the agent it did so, and blocks the
 * item rather than guessing when that merge conflicts.
 *
 * Part 1 exercises mergeDependencies against REAL git repos (the helper is all
 * git behaviour — stubbing it would assert nothing). Part 2 stubs the session
 * layer and asserts executeItem's wiring, in the style of journal-ordering.test.js.
 *
 * Zero-dep: run with `node dependency-integration.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');

const RUNNER_DIR = path.resolve(__dirname, '..');
const worktree = require(path.join(RUNNER_DIR, 'lib/worktree'));
const headless = require(path.join(RUNNER_DIR, 'lib/headless'));
const backlog = require(path.join(RUNNER_DIR, 'lib/backlog'));

const git = (cwd, cmd) => execSync(`git ${cmd}`, { cwd, stdio: 'pipe' }).toString().trim();

// Part 2 replaces worktree.mergeDependencies with a stub at module load, which
// is BEFORE main() runs part 1 — hold the real implementation now.
const mergeDependencies = worktree.mergeDependencies;

// ---------- part 1: mergeDependencies over real git ----------

/** A repo with `base`, plus one branch per [name, file, content] entry. */
function makeRepo(branches) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-dep-'));
  git(dir, 'init -q -b base');
  git(dir, 'config user.email t@t');
  git(dir, 'config user.name t');
  fs.writeFileSync(path.join(dir, 'README'), 'base\n');
  git(dir, 'add -A');
  git(dir, 'commit -qm base');
  for (const [name, file, content] of branches) {
    git(dir, `checkout -q -b ${name} base`);
    fs.writeFileSync(path.join(dir, file), content);
    git(dir, 'add -A');
    git(dir, `commit -qm ${name}`);
  }
  git(dir, 'checkout -q base');
  return dir;
}

function testMergeBringsDependencyCode() {
  const dir = makeRepo([['harness/47', 'select.ts', 'export const Select = 1\n']]);
  git(dir, 'checkout -q -b harness/48 base');

  const r = mergeDependencies(dir, ['harness/47']);

  assert.deepStrictEqual(r.merged, ['harness/47'], 'dependency branch reports merged');
  assert.deepStrictEqual(r.conflicted, [], 'no conflicts');
  assert.ok(fs.existsSync(path.join(dir, 'select.ts')),
    'the dependency\'s file must exist in the worktree — this is the whole point');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testMergeIsIdempotentOnResume() {
  const dir = makeRepo([['harness/47', 'select.ts', 'export const Select = 1\n']]);
  git(dir, 'checkout -q -b harness/48 base');

  mergeDependencies(dir, ['harness/47']);
  const second = mergeDependencies(dir, ['harness/47']);

  assert.deepStrictEqual(second.merged, ['harness/47'], 'a resumed branch re-merges as a no-op, not a failure');
  assert.strictEqual(git(dir, 'status --porcelain'), '', 'tree stays clean');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testConflictAbortsAndLeavesTreeClean() {
  const dir = makeRepo([['harness/47', 'shared.ts', 'export const V = "from-47"\n']]);
  git(dir, 'checkout -q -b harness/48 base');
  fs.writeFileSync(path.join(dir, 'shared.ts'), 'export const V = "from-48"\n');
  git(dir, 'add -A');
  git(dir, 'commit -qm conflicting');

  const r = mergeDependencies(dir, ['harness/47']);

  assert.deepStrictEqual(r.conflicted, ['harness/47'], 'conflict is reported, not resolved by guesswork');
  assert.deepStrictEqual(r.merged, [], 'nothing counts as merged');
  assert.strictEqual(git(dir, 'status --porcelain'), '',
    'merge must be aborted — a half-merged worktree would hand the agent a broken tree');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------- part 2: executeItem wiring ----------

const prompts = [];        // prompts handed to sessions, so we can assert what the agent was told
let mergeCalls = [];       // [wtPath, depBranches] per call
let mergeResult = { merged: [], conflicted: [] };
let specUpdates = [];      // [file, fields]

worktree.create = (repoDir, id) => ({ ok: true, path: `/tmp/harness-test/${id}`, branch: `harness/${id}`, resumed: false });
worktree.commitWip = () => {};
worktree.commitsAhead = () => 1;
worktree.remove = () => {};
worktree.branchFor = (id) => `harness/${id}`;
worktree.branchExists = () => true;
worktree.mergeDependencies = (wtPath, deps) => { mergeCalls.push([wtPath, deps]); return mergeResult; };
backlog.updateSpec = (file, fields) => { specUpdates.push([file, fields]); };

headless.RESULT_FILE = '.claude-harness-result.json';
headless.runSession = ({ prompt }) => {
  prompts.push(prompt);
  return Promise.resolve({
    ok: true, timedOut: false, finishedByWatchdog: false, rateLimited: false,
    exitCode: 0, costUsd: 0, numTurns: 1, resultText: '',
  });
};
headless.readResultFile = () => ({ status: 'completed', summary: 'done', pr_url: null });

const { executeItem } = require(path.join(RUNNER_DIR, 'run-backlog'));

function makeCtx() {
  return {
    repoDir: '/tmp/harness-test',
    cfg: {
      circuit_breaker_threshold: 3, circuit_breaker_sleep_minutes: 15,
      run_budget_usd: null, max_attempts: 2,
      per_item_timeout_minutes: 30, per_item_max_turns: 100,
      allowed_tools: [], claude_bin: 'claude', narrate: false,
      watchdog_grace_seconds: 90, watchdog_poll_seconds: 30,
      rate_limit_sleep_minutes: 60, worktree_root: 'auto', create_pr: false,
    },
    profile: { languages: ['js'], packageManagers: {}, frameworks: [], docker: {}, migrations: null, commands: {} },
    manifest: { exists: false, body: '' },
    tier: 'standard',
    baseBranch: 'main',
    journal: [],
    spentUsd: 0, consecutiveFailures: 0,
    succeeded: new Set(), activeWork: new Map(), openEntries: new Map(),
  };
}

function spec(id, dependsOn = []) {
  return { id, title: `Item ${id}`, file: `/tmp/${id}.md`, body: 'do the thing',
    attempts: 0, depends_on: dependsOn, priority: 1, status: 'ready', model_tier: null, rigor_override: null };
}

function reset() { prompts.length = 0; mergeCalls = []; specUpdates = []; }

async function testDependenciesMergedAndAnnounced() {
  reset();
  mergeResult = { merged: ['harness/47', 'harness/48'], conflicted: [] };
  const ctx = makeCtx();

  const r = await executeItem(spec('50', ['47', '48']), ctx);

  assert.strictEqual(r.status, 'needs-review');
  assert.strictEqual(mergeCalls.length, 1, 'dependency branches are merged exactly once');
  assert.deepStrictEqual(mergeCalls[0][1], ['harness/47', 'harness/48'], 'every dependency branch is offered');
  assert.ok(prompts[0].includes('harness/47, harness/48'),
    'the agent is TOLD which branches were integrated — otherwise it re-derives the gap and blocks');
  assert.ok(/already integrated/i.test(prompts[0]), 'prompt carries the integration heading');
  assert.ok(ctx.journal.join('\n').includes('integrated dependency branches: harness/47, harness/48'),
    'the journal records the integration for the reviewer');
}

async function testNoDependenciesLeavesPromptUnchanged() {
  reset();
  mergeResult = { merged: [], conflicted: [] };
  const ctx = makeCtx();

  const r = await executeItem(spec('47'), ctx);

  assert.strictEqual(r.status, 'needs-review');
  assert.strictEqual(mergeCalls.length, 0, 'no dependencies means no merge attempt');
  assert.ok(!/already integrated/i.test(prompts[0]),
    'an item with no dependencies must not be told about integration it never got');
}

async function testConflictBlocksTheItem() {
  reset();
  mergeResult = { merged: [], conflicted: ['harness/47'] };
  const ctx = makeCtx();

  const r = await executeItem(spec('50', ['47']), ctx);

  assert.strictEqual(r.status, 'blocked', 'an unresolvable dependency merge is a human decision');
  assert.ok(r.blocker.decision_needed.includes('harness/47'), 'the blocker names the conflicting branch');
  assert.ok(r.blocker.options.length >= 2 && r.blocker.recommendation, 'blocker is actionable, per the DECISIONS format');
  assert.strictEqual(prompts.length, 0, 'no session is started against a tree missing its foundation');
  assert.ok(specUpdates.some(([, f]) => f.status === 'blocked'), 'the spec is flipped to blocked');
  assert.strictEqual(ctx.activeWork.size, 0, 'the worktree is released, not left as residue');
}

async function main() {
  testMergeBringsDependencyCode();
  testMergeIsIdempotentOnResume();
  testConflictAbortsAndLeavesTreeClean();
  await testDependenciesMergedAndAnnounced();
  await testNoDependenciesLeavesPromptUnchanged();
  await testConflictBlocksTheItem();
  console.log('PASS: dependent items start with their dependencies integrated, and conflicts block instead of guessing');
}

main().then(() => process.exit(0)).catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
