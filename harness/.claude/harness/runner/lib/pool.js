#!/usr/bin/env node
/** Minimal dependency-aware async pool. */
'use strict';

/**
 * Run fn(item) over items with at most `limit` in flight.
 * `canStart(item, doneIds)` gates items on their dependencies; items whose
 * deps never complete are returned as skipped.
 */
async function pool(items, limit, fn, canStart) {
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
    if (inFlight.size) {
      await Promise.race(inFlight.values());
    } else if (!launched && pending.length) {
      // nothing can start and nothing is running -> unsatisfiable deps
      for (const item of pending) results.push({ item, result: { skipped: true, reason: 'unsatisfied dependencies' } });
      break;
    }
  }
  return results;
}

module.exports = { pool };
