#!/usr/bin/env node
/**
 * Test: `--only` narrows a run to named items without corrupting dependency
 * resolution.
 *
 * Why it exists: with several unrelated `ready` items sitting at a lower
 * (better) priority, `--max-items` cannot express "run exactly this chain" —
 * it takes the cheapest N, which is the wrong N when you are re-running one
 * reworked chain. The subtle part is that the filter must apply to what may be
 * PICKED UP, not to the dependency lookup: filtering the whole spec set would
 * make an excluded dependency read as missing and strand the item instead.
 *
 * Zero-dep: run with `node select-only.test.js`. Exit 0 = pass.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const backlog = require(path.join(path.resolve(__dirname, '..'), 'lib/backlog'));

const spec = (id, status, priority, depends_on = []) => ({
  id, status, priority, depends_on,
  title: `item ${id}`,
  body: '## Scope\nstuff\n\n## Acceptance criteria\n- [ ] a thing\n',
});

// 050/051 are cheaper (p6) than the chain we actually want, so an unfiltered
// selection takes them first — this is the real backlog shape as of 2026-08-16.
const SPECS = [
  spec('050', 'ready', 6),
  spec('051', 'ready', 6, ['050']),
  spec('054', 'ready', 8),
  spec('055', 'ready', 8, ['054']),
  spec('056', 'ready', 9, ['055']),
  spec('059', 'done', 9),
  spec('061', 'draft', 9, ['059']),
];

const ids = (out) => out.map((s) => s.id);

function testWithoutOnlyTheCheapItemsWin() {
  const out = backlog.selectForRun(SPECS, 3);
  assert.ok(out.some((s) => s.id === '050'), 'unfiltered run takes the cheap items — the reason --only exists');
  console.log('PASS: unfiltered selection is priority-driven');
}

function testOnlyRestrictsToTheNamedChain() {
  const out = backlog.selectForRun(SPECS, 5, new Set(['054', '055', '056']));
  assert.deepStrictEqual(ids(out), ['054', '055', '056'], 'only the named chain, in dependency order');
  console.log('PASS: --only takes exactly the named chain');
}

function testExcludedDependencyIsStillSeenAtItsRealStatus() {
  // 055 depends on 054, which is NOT in the --only set. 054 is `ready`, i.e.
  // not satisfied, so 055 must not be selected — but it must be excluded for
  // that reason, not because filtering hid 054 from the lookup.
  const unsatisfied = backlog.selectForRun(SPECS, 5, new Set(['055']));
  assert.deepStrictEqual(ids(unsatisfied), [], '055 alone cannot run while 054 is still ready');

  // Same shape, but the excluded dependency is `done` — now it IS satisfied.
  const satisfied = backlog.selectForRun(
    SPECS.map((s) => (s.id === '054' ? { ...s, status: 'done' } : s)),
    5,
    new Set(['055'])
  );
  assert.deepStrictEqual(ids(satisfied), ['055'], 'a done dependency outside the --only set still satisfies');
  console.log('PASS: --only narrows pickup, not dependency resolution');
}

function testOnlyCannotResurrectANonReadyItem() {
  const out = backlog.selectForRun(SPECS, 5, new Set(['061']));
  assert.deepStrictEqual(ids(out), [], 'a draft item is not runnable just because it was named');
  console.log('PASS: --only never overrides status or the DoR gate');
}

testWithoutOnlyTheCheapItemsWin();
testOnlyRestrictsToTheNamedChain();
testExcludedDependencyIsStillSeenAtItsRealStatus();
testOnlyCannotResurrectANonReadyItem();
console.log('\nALL PASS: select-only');
