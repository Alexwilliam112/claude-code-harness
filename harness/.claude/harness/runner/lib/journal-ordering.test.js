#!/usr/bin/env node
/**
 * Regression test: the unattended runner journals each item's lines under that
 * item's OWN heading, even when items run concurrently.
 *
 * The bug: executeItem pushed lines one-by-one into a shared ctx.journal array
 * across `await` points, so a slower item's summary landed under a faster
 * item's heading (off-by-one). The fix buffers each item's lines privately and
 * splices them in atomically at the end.
 *
 * Strategy: stub the dependency modules (require-cache references are shared
 * with the runner), force a deterministic interleave where item A yields while
 * item B races ahead, run both through the real executeItem concurrently, then
 * assert every item's `summary` line sits under its matching `###` heading.
 *
 * Zero-dep: run with `node journal-ordering.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const RUNNER_DIR = path.resolve(__dirname, '..');
const worktree = require(path.join(RUNNER_DIR, 'lib/worktree'));
const headless = require(path.join(RUNNER_DIR, 'lib/headless'));
const backlog = require(path.join(RUNNER_DIR, 'lib/backlog'));

// --- stub dependencies (patch the shared module objects before requiring the runner) ---
worktree.create = (repoDir, id) => ({ ok: true, path: `/tmp/harness-test/${id}`, branch: `harness/${id}`, resumed: false });
worktree.commitWip = () => {};
worktree.commitsAhead = () => 1;           // non-hollow completion
worktree.remove = () => {};
worktree.branchFor = (id) => `harness/${id}`;
backlog.updateSpec = () => {};

// Deterministic interleave: A's session takes longer than B's, so B finishes
// and appends its lines while A is still awaiting. Under the old shared-array
// code this is exactly when A's later lines would misfile under B's heading.
const DELAY = { A: 40, B: 5 };
headless.RESULT_FILE = '.claude-harness-result.json';
headless.runSession = ({ label }) =>
  new Promise((resolve) => setTimeout(() => resolve({
    ok: true, timedOut: false, finishedByWatchdog: false, rateLimited: false,
    exitCode: 0, costUsd: 0, numTurns: 1, resultText: '',
  }), DELAY[label] || 5));
// Summary is keyed to the worktree path so each item gets its own text.
headless.readResultFile = (wtPath) => {
  const id = path.basename(wtPath);
  return { status: 'completed', summary: `SUMMARY-${id}`, pr_url: null };
};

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
      rate_limit_sleep_minutes: 60, worktree_root: 'auto',
      create_pr: false,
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

function spec(id) {
  return { id, title: `Item ${id}`, file: `/tmp/${id}.md`, body: 'do the thing',
    attempts: 0, depends_on: [], priority: 1, status: 'ready', model_tier: null, rigor_override: null };
}

/** Parse the journal into {heading -> [lines]} by walking the flat array. */
function groupByHeading(journal) {
  const text = journal.join('\n');
  const groups = {};
  let current = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^### (\S+)/);
    if (m) { current = m[1]; groups[current] = []; continue; }
    if (current) groups[current].push(line);
  }
  return groups;
}

async function main() {
  const ctx = makeCtx();
  // Run concurrently, exactly as pool() would.
  const [rA, rB] = await Promise.all([executeItem(spec('A'), ctx), executeItem(spec('B'), ctx)]);

  assert.strictEqual(rA.status, 'needs-review', 'A should complete');
  assert.strictEqual(rB.status, 'needs-review', 'B should complete');

  const groups = groupByHeading(ctx.journal);
  assert.ok(groups.A, 'journal has an A heading');
  assert.ok(groups.B, 'journal has a B heading');

  // The core assertion: each summary lives under its OWN heading, none under the other's.
  assert.ok(groups.A.some((l) => l.includes('SUMMARY-A')), 'A\'s summary is under A');
  assert.ok(groups.B.some((l) => l.includes('SUMMARY-B')), 'B\'s summary is under B');
  assert.ok(!groups.A.some((l) => l.includes('SUMMARY-B')), 'B\'s summary must NOT be under A');
  assert.ok(!groups.B.some((l) => l.includes('SUMMARY-A')), 'A\'s summary must NOT be under B (the off-by-one bug)');

  // And each item's block is contiguous: heading immediately followed by its own started/attempt/outcome/summary.
  assert.ok(groups.A.some((l) => l.startsWith('- started')), 'A block has its started line');
  assert.ok(groups.B.some((l) => l.startsWith('- started')), 'B block has its started line');

  console.log('PASS: journal groups each item under its own heading under concurrency');
}

main().then(() => process.exit(0)).catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
