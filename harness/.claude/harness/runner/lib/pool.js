#!/usr/bin/env node
/** Minimal dependency-aware async pool. */
'use strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run fn(item) over items with at most `limit` in flight.
 * `canStart(item, doneIds)` gates items on their dependencies.
 *
 * opts.isWaiting(item, ctx) — optional: true when an item cannot start YET but
 *   will be able to once something outside the pool happens (e.g. the sprint
 *   runner integrating a dependency into the base branch). Such items keep the
 *   pool alive, re-checked every opts.pollMs, instead of being skipped.
 *   ctx = { pendingIds, inFlightIds }.
 * Items that can never start are returned as skipped.
 */
async function pool(items, limit, fn, canStart, opts = {}) {
  const pollMs = opts.pollMs || 15000;
  const isWaiting = opts.isWaiting || null;
  const results = [];
  const pending = [...items];
  const doneIds = new Set();
  const inFlight = new Map();

  async function launch(item) {
    const p = (async () => {
      const result = await fn(item);
      doneIds.add(item.id);
      inFlight.delete(item.id);
      results.push({ item, result });
    })();
    inFlight.set(item.id, p);
  }

  while (pending.length || inFlight.size) {
    let launched = false;
    for (let i = 0; i < pending.length && inFlight.size < limit; i++) {
      const item = pending[i];
      if (!canStart || canStart(item, doneIds)) {
        pending.splice(i, 1); i--;
        await launch(item);
        launched = true;
      }
    }
    const ctx = { pendingIds: new Set(pending.map((p) => p.id)), inFlightIds: new Set(inFlight.keys()) };
    const waiting = isWaiting ? pending.filter((p) => isWaiting(p, ctx)) : [];
    if (inFlight.size) {
      // With items waiting on an external event, wake periodically as well as on completion.
      await (waiting.length ? Promise.race([...inFlight.values(), sleep(pollMs)]) : Promise.race(inFlight.values()));
    } else if (!launched && pending.length) {
      if (waiting.length) { await sleep(pollMs); continue; }
      // nothing can start, nothing is running, nothing is coming -> unsatisfiable deps
      for (const item of pending) results.push({ item, result: { skipped: true, reason: 'unsatisfied dependencies' } });
      break;
    }
  }
  return results;
}

module.exports = { pool };
