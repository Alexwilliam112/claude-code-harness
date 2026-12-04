#!/usr/bin/env node
/**
 * Test: the close guard refuses to flip an item to `done` while the code it
 * claims to have shipped is not on the integration branch.
 *
 * Why it exists: item 110 was closed `done` by a backlog-only commit while its
 * actual upgrade commit never merged to `dev` — `git merge-base --is-ancestor
 * <sha> dev` returned false, and nothing checked. The false close was caught
 * only by chance. This guard makes that catch deterministic.
 *
 * Ancestry is pure git, so these run against a REAL throwaway repo — stubbing
 * git would assert nothing about the thing that can lie. Cases covered:
 *   - blocked: a referenced commit that is NOT an ancestor of the branch
 *   - allowed: the same commit once it IS an ancestor (merged in)
 *   - exempt: a code-less item (no pr_url, no referenced commit)
 *   - blocked: an item that claims code (pr_url) but records no verifiable sha
 *
 * Zero-dep: run with `node close-guard.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const backlog = require('./backlog');

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`  ok  ${name}\n`);
  } catch (err) {
    failures.push({ name, err });
    process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`);
  }
}

function sh(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }

/**
 * A repo with an integration branch `dev` and a feature branch `feature` whose
 * commit is NOT yet merged into dev. Returns the feature commit sha.
 */
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-guard-'));
  sh('git init -q -b dev', dir);
  sh('git config user.email t@t.t && git config user.name t', dir);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  sh('git add -A && git commit -q -m init', dir);
  sh('git checkout -q -b feature', dir);
  fs.writeFileSync(path.join(dir, 'feature.txt'), 'feature\n');
  sh('git add -A && git commit -q -m feat', dir);
  const featureSha = sh('git rev-parse HEAD', dir);
  sh('git checkout -q dev', dir);
  return { dir, featureSha };
}

const specWith = (fields) => ({ id: '110', title: 'item 110', depends_on: [], body: '', pr_url: null, commit: null, ...fields });

function testBlocksWhenCommitNotAncestor() {
  const { dir, featureSha } = makeRepo();
  const res = backlog.closeGuard(specWith({ commit: featureSha }), { repoDir: dir, baseBranch: 'dev' });
  assert.strictEqual(res.ok, false, 'a commit absent from dev must block the close');
  assert.strictEqual(res.sha, featureSha, 'the blocking result names the missing sha');
  assert.ok(res.message.includes('110'), 'message names the spec id');
  assert.ok(res.message.includes(featureSha), 'message names the missing sha');
  assert.ok(res.message.includes('dev'), 'message names the branch checked');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testAllowsWhenCommitIsAncestor() {
  const { dir, featureSha } = makeRepo();
  // Land the code on dev — now the same commit IS an ancestor.
  sh('git merge -q --no-ff -m "merge feature" feature', dir);
  const res = backlog.closeGuard(specWith({ commit: featureSha }), { repoDir: dir, baseBranch: 'dev' });
  assert.strictEqual(res.ok, true, `a commit contained in dev must allow the close (got: ${res.message})`);
  assert.strictEqual(res.sha, featureSha);
  assert.ok(!res.exempt, 'a verified close is allowed, not exempted');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testExemptsCodeLessItem() {
  const { dir } = makeRepo();
  const res = backlog.closeGuard(specWith({}), { repoDir: dir, baseBranch: 'dev' });
  assert.strictEqual(res.ok, true, 'a code-less item is exempt, not blocked');
  assert.strictEqual(res.exempt, true, 'the exemption is explicit in the result');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testBlocksPrUrlWithoutVerifiableCommit() {
  const { dir } = makeRepo();
  const res = backlog.closeGuard(
    specWith({ pr_url: 'https://bitbucket.org/x/y/pull-requests/9' }),
    { repoDir: dir, baseBranch: 'dev' },
  );
  assert.strictEqual(res.ok, false, 'a code-claiming item with no verifiable sha cannot be closed');
  assert.ok(res.message.includes('pr_url') || res.message.includes('bitbucket'), 'message explains the pr_url gap');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testCallerShaOverrideIsVerifiedToo() {
  const { dir, featureSha } = makeRepo();
  // The supervisor passes the merge it just made as `sha`; an unmerged one blocks.
  const res = backlog.closeGuard(specWith({}), { repoDir: dir, baseBranch: 'dev', sha: featureSha });
  assert.strictEqual(res.ok, false, 'a caller-supplied sha absent from dev must block');
  assert.strictEqual(res.sha, featureSha);
  fs.rmSync(dir, { recursive: true, force: true });
}

function testReferencedCommitPrefersDeclaredAnchorOverProse() {
  // Body names two shas in prose (the false close, the real commit) — neither
  // may be inferred; only the declared `commit` field is the anchor.
  const body = 'The close commit `90c084f` changed only docs; the upgrade `45fc90c` never merged.';
  assert.strictEqual(backlog.referencedCommit(specWith({ body })), null, 'prose hex is never inferred');
  assert.strictEqual(backlog.referencedCommit(specWith({ body, commit: 'deadbeef' })), 'deadbeef', 'declared commit wins');
  // A structured body marker is a legitimate declared anchor.
  assert.strictEqual(backlog.referencedCommit(specWith({ body: 'code-commit: 45fc90c' })), '45fc90c', 'body marker is honoured');
}

function main() {
  process.stdout.write('\nclose-guard — the done count must never credit code absent from the branch\n');
  test('blocks a done flip when the referenced commit is not an ancestor', testBlocksWhenCommitNotAncestor);
  test('allows the close once the referenced commit is an ancestor', testAllowsWhenCommitIsAncestor);
  test('exempts a code-less item (no pr_url, no referenced commit)', testExemptsCodeLessItem);
  test('blocks a pr_url-carrying item that records no verifiable commit', testBlocksPrUrlWithoutVerifiableCommit);
  test('verifies a caller-supplied sha override too', testCallerShaOverrideIsVerifiedToo);
  test('referencedCommit uses the declared anchor, never prose hex', testReferencedCommitPrefersDeclaredAnchorOverProse);

  if (failures.length) {
    process.stdout.write(`\n${failures.length} FAILED of ${passed + failures.length}\n`);
    for (const f of failures) process.stdout.write(`\n${f.name}:\n${f.err.stack}\n`);
    process.exit(1);
  }
  process.stdout.write(`\nALL PASS: close-guard (${passed})\n`);
}

main();
