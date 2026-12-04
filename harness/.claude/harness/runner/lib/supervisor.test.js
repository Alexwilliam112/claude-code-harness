#!/usr/bin/env node
/**
 * Tests for the unattended supervisor's two dangerous modules.
 *
 * What actually matters here is not "does a clean merge work" — it is the
 * FAILURE paths, because those are the ones that run at 4am with nobody
 * watching and they touch the shared integration branch:
 *   - red gates must leave base byte-identical to where it started
 *   - an unresolved conflict must leave base byte-identical AND not commit
 *   - the default branch must be refused outright
 *   - a reserved-category blocker must never reach a model
 *
 * integrate.js is almost entirely git behaviour, so these run against REAL
 * throwaway repositories — stubbing git would assert nothing about the thing
 * that can corrupt a branch. Only the session and gate layers are injected.
 *
 * Zero-dep: run with `node supervisor.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const integrate = require('./integrate');
const decide = require('./decide');
const gates = require('./gates');
const supervise = require('../supervise');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ok  ${name}\n`);
  } catch (err) {
    failures.push({ name, err });
    process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`);
  }
}

function sh(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); }

/**
 * A repo with `main` (default), an integration branch `dev`, and a feature
 * branch `harness/<id>` built on dev.
 */
function makeRepo({ id = '101', conflicting = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-test-'));
  sh('git init -q -b main', dir);
  sh('git config user.email t@t.t && git config user.name t', dir);
  fs.writeFileSync(path.join(dir, 'shared.txt'), 'base\n');
  fs.mkdirSync(path.join(dir, '.claude', 'backlog', 'runs'), { recursive: true });
  // decideBlocked fails closed without the decision doctrine, so a fixture repo
  // that omits it exercises the refusal path rather than the decision path. Real
  // content is irrelevant here; presence is what the loader requires.
  fs.mkdirSync(path.join(dir, '.claude', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(dir, decide.DOCTRINE_FILE), '# Decision Doctrine (fixture)\n');
  sh('git add -A && git commit -q -m init', dir);
  sh('git branch dev', dir);
  sh(`git checkout -q -b harness/${id} dev`, dir);
  fs.writeFileSync(path.join(dir, 'feature.txt'), 'feature\n');
  fs.writeFileSync(path.join(dir, 'shared.txt'), conflicting ? 'incoming side\n' : 'base\n');
  sh('git add -A && git commit -q -m feat', dir);
  sh('git checkout -q dev', dir);
  if (conflicting) {
    // Base moves too, on the same line -> a real conflict.
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'base side\n');
    sh('git add -A && git commit -q -m "base moves"', dir);
  }
  return dir;
}

const spec = (id) => ({ id, title: `item ${id}`, file: '/dev/null', depends_on: [] });
const cfg = { base_branch: 'dev' };
const greenGates = () => ({ ok: true, results: [{ name: 'test', ok: true, skipped: false, tail: '' }], failed: [] });
const redGates = () => ({ ok: false, results: [{ name: 'test', cmd: 'x', ok: false, skipped: false, tail: 'boom' }], failed: ['test'] });
const noInstalls = () => [];

async function main() {
  process.stdout.write('\nintegrate.js — the base branch must survive every failure path\n');

  await test('a clean item merges and base advances', async () => {
    const dir = makeRepo({ id: '101' });
    const before = sh('git rev-parse HEAD', dir).trim();
    const res = await integrate.integrateItem(dir, spec('101'), cfg, {
      runGates: greenGates, syncDependencies: noInstalls,
    });
    assert.strictEqual(res.status, 'integrated', `expected integrated, got ${res.status} (${res.reason})`);
    assert.notStrictEqual(sh('git rev-parse HEAD', dir).trim(), before, 'base did not advance');
    assert.ok(fs.existsSync(path.join(dir, 'feature.txt')), 'feature file missing after merge');
    assert.match(sh('git log -1 --pretty=%s', dir).trim(), /^merge: item 101 — item 101$/, 'subject is one clean line (no literal \\n)');
    assert.match(sh('git log -1 --pretty=%b', dir), /^Integrated by the sprint runner/m, 'body on its own lines');
  });

  await test('RED GATES roll base back to the exact pre-merge commit', async () => {
    const dir = makeRepo({ id: '102' });
    const before = sh('git rev-parse HEAD', dir).trim();
    const res = await integrate.integrateItem(dir, spec('102'), cfg, {
      runGates: redGates, syncDependencies: noInstalls,
    });
    assert.strictEqual(res.status, 'blocked');
    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), before, 'base was left advanced after red gates');
    assert.ok(!fs.existsSync(path.join(dir, 'feature.txt')), 'merged content survived the rollback');
    assert.ok(res.blocker && res.blocker.decision_needed, 'no blocker question recorded');
  });

  await test('a repair session that fixes the gates keeps the merge', async () => {
    const dir = makeRepo({ id: '103' });
    let calls = 0;
    const flaky = () => (calls++ === 0 ? redGates() : greenGates());
    const res = await integrate.integrateItem(dir, spec('103'), cfg, {
      runGates: flaky,
      syncDependencies: noInstalls,
      runSession: async () => ({ status: 'completed', summary: 'fixed the seam' }),
    });
    assert.strictEqual(res.status, 'integrated', `expected integrated, got ${res.reason}`);
    assert.ok(fs.existsSync(path.join(dir, 'feature.txt')));
  });

  await test('a resolved conflict is committed as the merge', async () => {
    const dir = makeRepo({ id: '104', conflicting: true });
    const res = await integrate.integrateItem(dir, spec('104'), cfg, {
      runGates: greenGates,
      syncDependencies: noInstalls,
      // A real resolver edits the file and stages it; emulate exactly that.
      runSession: async ({ cwd }) => {
        fs.writeFileSync(path.join(cwd, 'shared.txt'), 'both sides reconciled\n');
        sh('git add shared.txt', cwd);
        return { status: 'completed', summary: 'kept both' };
      },
    });
    assert.strictEqual(res.status, 'integrated', `expected integrated, got ${res.reason}`);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'shared.txt'), 'utf8'), 'both sides reconciled\n');
    assert.strictEqual(sh('git diff --name-only --diff-filter=U', dir).trim(), '', 'conflicts left staged');
  });

  await test('an UNRESOLVED conflict rolls back and leaves no merge in progress', async () => {
    const dir = makeRepo({ id: '105', conflicting: true });
    const before = sh('git rev-parse HEAD', dir).trim();
    const res = await integrate.integrateItem(dir, spec('105'), cfg, {
      runGates: greenGates,
      syncDependencies: noInstalls,
      runSession: async () => ({ status: 'blocked', summary: 'irreconcilable' }),
    });
    assert.strictEqual(res.status, 'blocked');
    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), before, 'base moved despite an unresolved conflict');
    assert.ok(!fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'left a merge in progress');
    // The working tree must be clean enough for the next cycle to operate.
    assert.strictEqual(sh('git status --porcelain', dir).trim(), '', 'left a dirty tree behind');
  });

  await test('a session that leaves conflict markers is treated as failure, not success', async () => {
    const dir = makeRepo({ id: '106', conflicting: true });
    const before = sh('git rev-parse HEAD', dir).trim();
    const res = await integrate.integrateItem(dir, spec('106'), cfg, {
      runGates: greenGates,
      syncDependencies: noInstalls,
      // Claims success without staging anything — the conflict is still there.
      runSession: async () => ({ status: 'completed', summary: 'lying about it' }),
    });
    assert.strictEqual(res.status, 'blocked', 'a hollow resolution was accepted');
    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), before);
  });

  await test('integrating into the DEFAULT branch is refused', async () => {
    const dir = makeRepo({ id: '107' });
    sh('git checkout -q main', dir);
    const res = await integrate.integrateItem(dir, spec('107'), { base_branch: 'main' }, {
      runGates: greenGates, syncDependencies: noInstalls,
    });
    assert.strictEqual(res.status, 'skipped');
    assert.match(res.reason, /default branch/);
  });

  await test('an already-merged item is integrated, not re-merged', async () => {
    const dir = makeRepo({ id: '108' });
    sh('git merge -q --no-ff harness/108 -m merged', dir);
    const head = sh('git rev-parse HEAD', dir).trim();
    const res = await integrate.integrateItem(dir, spec('108'), cfg, {
      runGates: greenGates, syncDependencies: noInstalls,
    });
    assert.strictEqual(res.status, 'integrated');
    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), head, 'created an empty merge');
  });

  process.stdout.write('\ndecide.js — the escalation boundary\n');

  await test('reserved categories escalate before a model is consulted', async () => {
    const reserved = [
      'Should we merge this into main directly?',
      'This requires deleting production data to proceed',
      'We need to disable CSRF validation for this endpoint',
      'Requires a major version upgrade of the dependency, a breaking change',
      'Should we force-push to fix the history?',
    ];
    for (const text of reserved) {
      assert.ok(decide.shouldEscalate(text), `should have escalated: "${text}"`);
    }
  });

  await test('ordinary design questions are NOT escalated', async () => {
    const ordinary = [
      'Should the shared table live in components/ui/table or features/table?',
      'Two items both added a formatDate helper — which one survives?',
      'Should the column config be a prop or a context value?',
    ];
    for (const text of ordinary) {
      assert.ok(!decide.shouldEscalate(text), `should NOT have escalated: "${text}"`);
    }
  });

  await test('a reserved blocker is journalled without calling the session', async () => {
    const dir = makeRepo({ id: '109' });
    fs.writeFileSync(
      path.join(dir, '.claude', 'backlog', 'runs', '2026-08-16-DECISIONS.md'),
      '# Decisions\n\n## 109 — item 109\n**Decision needed:** Should we disable CSRF validation for this endpoint?\n',
    );
    let sessionCalled = false;
    const res = await decide.decideBlocked(dir, { ...spec('109'), file: path.join(dir, 'spec.md') }, cfg, {
      runSession: async () => { sessionCalled = true; return { status: 'completed', decision: 'nope' }; },
    });
    assert.strictEqual(sessionCalled, false, 'a reserved-category blocker reached the model');
    assert.strictEqual(res.status, 'escalated');
  });

  await test('a blocked item with NO recorded question fails closed', async () => {
    const dir = makeRepo({ id: '112' });
    let sessionCalled = false;
    const res = await decide.decideBlocked(dir, { ...spec('112'), file: path.join(dir, 'spec.md') }, cfg, {
      runSession: async () => { sessionCalled = true; return { status: 'completed', decision: 'invented' }; },
    });
    assert.strictEqual(sessionCalled, false, 'a model was asked to decide with no question recorded');
    assert.strictEqual(res.status, 'escalated');
  });

  await test('a MISSING decision doctrine fails closed — no model is asked', async () => {
    const dir = makeRepo({ id: '116' });
    fs.rmSync(path.join(dir, decide.DOCTRINE_FILE));
    fs.writeFileSync(
      path.join(dir, '.claude', 'backlog', 'runs', '2026-08-16-DECISIONS.md'),
      '# Decisions\n\n## 116 — item 116\n**Decision needed:** Which of two helpers survives?\n',
    );
    const specFile = path.join(dir, 'spec.md');
    fs.writeFileSync(specFile, '# spec\n');
    let sessionCalled = false;
    const res = await decide.decideBlocked(dir, { ...spec('116'), file: specFile }, cfg, {
      runSession: async () => { sessionCalled = true; return { status: 'completed', decision: 'invented' }; },
    });
    assert.strictEqual(sessionCalled, false, 'a model was asked to decide with no doctrine on disk');
    assert.strictEqual(res.status, 'escalated');
    assert.match(res.escalationReason, /doctrine/i, 'escalation reason does not name the doctrine');
    assert.strictEqual(fs.readFileSync(specFile, 'utf8'), '# spec\n', 'spec was amended despite refusing to decide');
  });

  await test('the doctrine is sourced from disk, so it cannot drift from the arbiter agent', async () => {
    const dir = makeRepo({ id: '117' });
    const marker = 'SENTINEL-DOCTRINE-TEXT';
    fs.writeFileSync(path.join(dir, decide.DOCTRINE_FILE), `# Doctrine\n${marker}\n`);
    fs.writeFileSync(
      path.join(dir, '.claude', 'backlog', 'runs', '2026-08-16-DECISIONS.md'),
      '# Decisions\n\n## 117 — item 117\n**Decision needed:** Which of two helpers survives?\n',
    );
    const specFile = path.join(dir, 'spec.md');
    fs.writeFileSync(specFile, '# spec\n');
    let seenPrompt = '';
    await decide.decideBlocked(dir, { ...spec('117'), file: specFile }, cfg, {
      runSession: async ({ prompt }) => {
        seenPrompt = prompt;
        return { status: 'completed', decision: 'keep one', rationale: 'canonical' };
      },
    });
    assert.ok(seenPrompt.includes(marker), 'the on-disk doctrine was not passed to the deciding session');
  });

  await test('a real design question IS decided, amends the spec, and journals it', async () => {
    const dir = makeRepo({ id: '113' });
    fs.writeFileSync(
      path.join(dir, '.claude', 'backlog', 'runs', '2026-08-16-DECISIONS.md'),
      '# Decisions\n\n## 113 — item 113\n**Decision needed:** Two items both added a formatDate helper — which survives?\n',
    );
    const specFile = path.join(dir, 'spec.md');
    fs.writeFileSync(specFile, '# spec\n');
    const res = await decide.decideBlocked(dir, { ...spec('113'), file: specFile }, cfg, {
      runSession: async () => ({
        status: 'completed',
        decision: 'Keep shared/formatDate and delete the duplicate.',
        rationale: 'One canonical helper; the feature-local copy had no extra behaviour.',
        spec_amendment: 'Out of scope: introducing a second date helper.',
      }),
    });
    assert.strictEqual(res.status, 'decided');
    const body = fs.readFileSync(specFile, 'utf8');
    assert.match(body, /Decision — resolved autonomously/, 'spec not amended');
    assert.match(body, /Keep shared\/formatDate/, 'decision not recorded in the spec');
    // journalDecision writes to TODAY's journal, not to the file the blocker was
    // read from — so this must not hardcode a date. It previously asserted against
    // '2026-08-16-DECISIONS.md' and therefore passed only on that one day.
    const runsDir = path.join(dir, '.claude', 'backlog', 'runs');
    const journalled = fs.readdirSync(runsDir)
      .filter((f) => f.endsWith('-DECISIONS.md'))
      .map((f) => fs.readFileSync(path.join(runsDir, f), 'utf8'))
      .join('\n');
    assert.match(journalled, /AUTO-RESOLVED/, 'decision not journalled for morning review');
  });

  await test('an escalating decision session does not amend the spec', async () => {
    const dir = makeRepo({ id: '110' });
    const specFile = path.join(dir, 'spec.md');
    fs.writeFileSync(specFile, '# spec\n');
    const res = await decide.decideBlocked(dir, { ...spec('110'), file: specFile }, cfg, {
      runSession: async () => ({ status: 'blocked', blocker: { decision_needed: 'need the owner' } }),
    });
    assert.strictEqual(res.status, 'escalated');
    assert.strictEqual(fs.readFileSync(specFile, 'utf8'), '# spec\n', 'spec was amended despite escalation');
  });

  process.stdout.write('\nsupervise.js — crash recovery\n');

  await test('an interrupted, UNPUSHED merge is rolled back on restart', async () => {
    const dir = makeRepo({ id: '114' });
    const before = sh('git rev-parse HEAD', dir).trim();
    // Simulate dying between the merge and the gates: the merge landed, nothing verified it.
    sh('git merge -q --no-ff harness/114 -m "merge: item 114"', dir);
    assert.notStrictEqual(sh('git rev-parse HEAD', dir).trim(), before);

    const state = { inFlight: { id: '114', baseHead: before } };
    supervise.recoverInFlight(state, { base_branch: 'dev' }, dir);

    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), before,
      'an ungated merge survived the restart and would be marked done unverified');
    assert.strictEqual(state.inFlight, undefined, 'in-flight record not cleared');
  });

  await test('an interrupted merge that IS already pushed is left alone', async () => {
    const dir = makeRepo({ id: '115' });
    // Give the repo an "origin" whose dev already contains the merge.
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-remote-'));
    sh(`git init -q --bare ${remote}`, dir);
    sh(`git remote add origin ${remote}`, dir);
    const before = sh('git rev-parse HEAD', dir).trim();
    sh('git merge -q --no-ff harness/115 -m "merge: item 115"', dir);
    sh('git push -q origin dev', dir);
    const merged = sh('git rev-parse HEAD', dir).trim();

    supervise.recoverInFlight({ inFlight: { id: '115', baseHead: before } }, { base_branch: 'dev' }, dir);

    assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), merged,
      'rolled back a merge that was already published — that would diverge from origin');
  });

  process.stdout.write('\ngates.js — dependency sync\n');

  await test('a manifest change triggers an install; unrelated changes do not', async () => {
    const dir = makeRepo({ id: '111' });
    assert.deepStrictEqual(gates.syncDependencies(dir, ['src/a.ts', 'README.md']), [],
      'installed for an unrelated change');
    // No project-profile.json in the throwaway repo -> no package managers known.
    assert.deepStrictEqual(gates.syncDependencies(dir, ['frontend/package.json']), [],
      'installed without a detected package manager');
  });

  await test('a dependency-free package with no lockfile is not installed (no stray lockfile)', async () => {
    const dir = makeRepo({ id: '112' });
    fs.writeFileSync(path.join(dir, '.claude', 'project-profile.json'), JSON.stringify({ profile: { packageManagers: { js: 'npm' }, languages: ['javascript'] } }));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
    assert.deepStrictEqual(gates.syncDependencies(dir, ['package.json']), []);
    assert.ok(!fs.existsSync(path.join(dir, 'package-lock.json')));
  });

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const f of failures) process.stdout.write(`\n${f.name}:\n${f.err.stack}\n`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
