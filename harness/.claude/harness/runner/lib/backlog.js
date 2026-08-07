#!/usr/bin/env node
/**
 * Backlog store. Spec files (.claude/backlog/<id>-<slug>.md) are the single
 * source of truth; BACKLOG.md is a regenerated index. Statuses:
 * draft -> ready -> in-progress -> needs-review -> done, plus blocked.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../../lib/utils');

const STATUSES = ['draft', 'ready', 'in-progress', 'needs-review', 'blocked', 'done'];

function specFiles(dir) {
  return u.listFiles(u.backlogDir(dir), '.md')
    .filter((f) => !/^BACKLOG\.md$/i.test(path.basename(f)));
}

/** Normalize ids so `id: 001` (number 1) and `depends_on: [001]` (string "001") match. */
function normId(x) {
  return String(x).trim().replace(/^0+(?=\d)/, '');
}

function parseSpec(file) {
  const content = u.readFile(file);
  if (content == null) return null;
  const { meta, body } = u.frontmatter(content);
  if (meta.id === undefined || meta.id === null || meta.id === '') return null;
  return {
    file,
    id: normId(meta.id),
    title: meta.title || path.basename(file, '.md'),
    status: STATUSES.includes(meta.status) ? meta.status : 'draft',
    priority: Number.isFinite(meta.priority) ? meta.priority : 99,
    depends_on: Array.isArray(meta.depends_on) ? meta.depends_on.map(normId) : [],
    size: meta.size || null,
    attempts: Number.isFinite(meta.attempts) ? meta.attempts : 0,
    pr_url: meta.pr_url || null,
    rigor_override: meta.rigor_override || null,
    model_tier: meta.model_tier || null,
    body,
  };
}

function loadAll(dir) {
  return specFiles(dir).map(parseSpec).filter(Boolean);
}

/**
 * Definition-of-Ready check. A spec is runnable only when it has real
 * acceptance criteria, a scope section, and status "ready".
 */
function dorCheck(spec) {
  const problems = [];
  if (spec.status !== 'ready') problems.push(`status is "${spec.status}" (needs "ready")`);
  const body = spec.body || '';
  const acSection = body.match(/#+\s*Acceptance criteria([\s\S]*?)(\n#+\s|$)/i);
  const criteria = acSection ? (acSection[1].match(/^\s*- \[[ x]\]/gm) || []) : [];
  if (criteria.length === 0) problems.push('no checkbox acceptance criteria under "## Acceptance criteria"');
  if (!/#+\s*Scope/i.test(body)) problems.push('no "## Scope" section');
  return { ok: problems.length === 0, problems, criteriaCount: criteria.length };
}

/** Items eligible to run now: ready + DoR-valid + dependencies satisfied. */
function runnable(specs) {
  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  return specs.filter((s) => {
    if (s.status !== 'ready' || !dorCheck(s).ok) return false;
    return s.depends_on.every((dep) => {
      const d = byId[dep];
      return d && (d.status === 'done' || d.status === 'needs-review');
    });
  });
}

/**
 * Select up to `max` items for one run. Unlike runnable(), this admits whole
 * dependency CHAINS: an item qualifies when each dependency is already
 * done/needs-review OR is itself selected (the pool gates actual start order
 * on real outcomes). Items are taken in topological order; an item whose
 * dependency didn't fit under the cap is not taken.
 */
function selectForRun(specs, max) {
  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  const eligible = specs.filter((s) => s.status === 'ready' && dorCheck(s).ok);
  const eligibleIds = new Set(eligible.map((s) => s.id));
  const admissible = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of eligible) {
      if (admissible.has(s.id)) continue;
      const ok = s.depends_on.every((d) => {
        const dep = byId[d];
        return (dep && ['done', 'needs-review'].includes(dep.status)) ||
               (eligibleIds.has(d) && admissible.has(d));
      });
      if (ok) { admissible.add(s.id); grew = true; }
    }
  }
  const ordered = topoSort(specs.filter((s) => admissible.has(s.id)));
  const taken = new Set();
  const out = [];
  for (const s of ordered) {
    if (out.length >= max) break;
    const depsOk = s.depends_on.every((d) => {
      const dep = byId[d];
      return (dep && ['done', 'needs-review'].includes(dep.status)) || taken.has(d);
    });
    if (depsOk) { taken.add(s.id); out.push(s); }
  }
  return out;
}

/**
 * Diagnose ready items that can NOT run: dead/missing/unratified dependencies,
 * failed DoR. Silent stranding is how whole subtrees die unnoticed — always
 * surface this in the journal and preflight.
 */
function diagnoseStranded(specs, selectedIds) {
  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  const out = [];
  for (const s of specs) {
    if (s.status !== 'ready' || selectedIds.has(s.id)) continue;
    const reasons = [];
    const dor = dorCheck(s);
    if (!dor.ok) reasons.push(...dor.problems.map((p) => `DoR: ${p}`));
    for (const d of s.depends_on) {
      const dep = byId[d];
      if (!dep) reasons.push(`dependency ${d} is MISSING from the queue`);
      else if (dep.status === 'blocked') reasons.push(`dependency ${d} is blocked (needs a human decision)`);
      else if (dep.status === 'draft') reasons.push(`dependency ${d} is still draft (not ratified)`);
      else if (!['done', 'needs-review', 'ready'].includes(dep.status)) reasons.push(`dependency ${d} is ${dep.status}`);
    }
    if (!reasons.length) reasons.push('did not fit under max_items this run (or its dependency chain is circular — check depends_on)');
    out.push({ id: s.id, title: s.title, reasons });
  }
  return out;
}

/** Topological order (by depends_on), ties broken by priority then id. */
function topoSort(specs) {
  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  const visited = new Set(), out = [];
  function visit(s, stack = new Set()) {
    if (visited.has(s.id) || stack.has(s.id)) return; // cycles: fall back to priority order
    stack.add(s.id);
    for (const dep of s.depends_on) if (byId[dep]) visit(byId[dep], stack);
    stack.delete(s.id);
    visited.add(s.id);
    out.push(s);
  }
  for (const s of [...specs].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))) visit(s);
  return out.filter((s) => specs.includes(s));
}

/** Rewrite frontmatter fields of a spec file (status, attempts, pr_url...). */
function updateSpec(file, fields) {
  const content = u.readFile(file);
  if (content == null) return false;
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return false;
  let head = m[1];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const line = `${key}: ${value}`;
    if (new RegExp(`^${key}:.*$`, 'm').test(head)) head = head.replace(new RegExp(`^${key}:.*$`, 'm'), line);
    else head += `\n${line}`;
  }
  fs.writeFileSync(file, `---\n${head}\n---\n${m[2]}`);
  return true;
}

/** Regenerate the human-readable BACKLOG.md index from spec files. */
function regenIndex(dir) {
  const specs = loadAll(dir).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const rows = specs.map((s) => {
    const dor = s.status === 'draft' ? (dorCheck({ ...s, status: 'ready' }).ok ? ' (DoR ok — flip to ready)' : ' (DoR incomplete)') : '';
    const deps = s.depends_on.length ? ` deps:[${s.depends_on.join(',')}]` : '';
    const pr = s.pr_url ? ` [PR](${s.pr_url})` : '';
    return `| ${s.id} | ${s.title} | ${s.status}${dor} | ${s.priority}${deps} |${pr} |`;
  });
  const content = `# Backlog

<!-- Generated from spec files by the harness — edit the spec files, not this table. -->
Updated: ${u.dateTimeString()}

| ID | Title | Status | Priority | PR |
|----|-------|--------|----------|----|
${rows.join('\n') || '| — | (empty) | | | |'}

Statuses: draft → ready → in-progress → needs-review → done; blocked needs a human decision (see runs/*-DECISIONS.md).
`;
  u.writeFile(path.join(u.backlogDir(dir), 'BACKLOG.md'), content);
  return specs.length;
}

module.exports = { STATUSES, normId, loadAll, parseSpec, dorCheck, runnable, selectForRun, diagnoseStranded, topoSort, updateSpec, regenIndex };
