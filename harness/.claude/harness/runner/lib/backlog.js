#!/usr/bin/env node
/**
 * Backlog store. Spec files (.claude/backlog/<id>-<slug>.md) are the single
 * source of truth; BACKLOG.md is a regenerated index. Statuses:
 * draft -> ready -> in-progress -> needs-review -> done, plus blocked.
 *
 * Finished specs are filed under .claude/backlog/completed/ to keep the working
 * directory readable once a project has hundreds of them. That is a FILING
 * decision only: loadAll() reads both directories, so an archived item is still
 * a first-class citizen of dependency resolution — a live item may depend on
 * one, and topoSort/runnable/selectForRun see it at its real status.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../../lib/utils');

const STATUSES = ['draft', 'ready', 'in-progress', 'needs-review', 'blocked', 'done'];

/** Where finished specs are filed. */
function completedDir(dir) { return path.join(u.backlogDir(dir), 'completed'); }

/** Specs still in play, living at the backlog root. */
function rootSpecFiles(dir) {
  return u.listFiles(u.backlogDir(dir), '.md')
    .filter((f) => !/^BACKLOG\.md$/i.test(path.basename(f)));
}

/** Specs already filed under completed/. */
function completedSpecFiles(dir) {
  return u.listFiles(completedDir(dir), '.md');
}

/** Every spec, wherever it is filed. Dependency lookups MUST use this. */
function specFiles(dir) {
  return [...rootSpecFiles(dir), ...completedSpecFiles(dir)];
}

/**
 * File `done` specs into completed/, and pull anything reopened back out.
 *
 * Idempotent, so it is safe to call on every index regeneration. The reverse
 * direction matters as much as the forward one: a human who flips an archived
 * item back to `ready` must get it back where the runner and the eye expect it,
 * or the reopen silently does nothing.
 *
 * A name collision between the two directories is a duplicate-id symptom, not
 * something to resolve by deleting a spec — it is reported and skipped.
 */
function archiveCompleted(dir) {
  const result = { archived: [], restored: [], conflicts: [] };
  const root = u.backlogDir(dir);

  const move = (file, targetDir, bucket) => {
    const target = path.join(targetDir, path.basename(file));
    if (u.exists(target)) { result.conflicts.push(path.basename(file)); return; }
    u.ensureDir(targetDir);
    fs.renameSync(file, target);
    bucket.push(path.basename(file));
  };

  for (const file of rootSpecFiles(dir)) {
    const spec = parseSpec(file);
    if (spec && spec.status === 'done') move(file, completedDir(dir), result.archived);
  }
  for (const file of completedSpecFiles(dir)) {
    const spec = parseSpec(file);
    if (spec && spec.status !== 'done') move(file, root, result.restored);
  }
  return result;
}

/**
 * Resolve a spec path that may have been filed since it was captured. Callers
 * hold `spec.file` across a long run; an archive pass in between must not turn
 * a status write into a silent no-op (or worse, recreate the spec at its old
 * path so the id exists twice).
 */
function resolveSpecFile(file) {
  if (u.exists(file)) return file;
  const base = path.basename(file);
  const parent = path.dirname(file);
  const alt = path.basename(parent) === 'completed'
    ? path.join(path.dirname(parent), base)
    : path.join(parent, 'completed', base);
  return u.exists(alt) ? alt : file;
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
    commit: meta.commit || null,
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
 *
 * `only` (a Set of ids, or null) narrows what may be *picked up*; it does not
 * narrow the dependency lookup, so an excluded dependency is still seen at its
 * real status rather than silently reading as missing.
 */
function selectForRun(specs, max, only = null) {
  const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
  const eligible = specs.filter((s) =>
    s.status === 'ready' && dorCheck(s).ok && (!only || only.has(s.id)));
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

/**
 * The code commit a spec claims to have shipped, or null.
 *
 * Sources, most authoritative first: an override the caller passes (the merge
 * commit a just-run integration produced), the `commit` frontmatter field, or a
 * `commit:` / `merge_commit:` / `code-commit:` marker in the body. Free-text hex
 * in prose is deliberately NOT scanned: a spec body routinely NAMES commits it
 * is reasoning about (the false close, a cherry-pick source), so guessing which
 * one is "the" landed commit is how a guard starts lying. The anchor must be
 * declared, not inferred.
 */
function referencedCommit(spec, opts = {}) {
  if (opts.sha) return String(opts.sha).trim();
  if (spec && spec.commit) return String(spec.commit).trim();
  const body = (spec && spec.body) || '';
  const m = body.match(/^\s*(?:code-commit|merge_commit|landed-commit)\s*:\s*`?([0-9a-f]{7,40})`?/im);
  return m ? m[1] : null;
}

/** Real-git ancestry test: is `sha` contained in `branch`? Unknown sha → false. */
function gitIsAncestor(repoDir, sha, branch) {
  return u.run(`git merge-base --is-ancestor ${sha} ${branch}`, { cwd: repoDir }).code === 0;
}

/**
 * Guard the close path: refuse to flip an item to `done` while the code it
 * claims to have shipped is not an ancestor of the integration branch.
 *
 * The audit-trail hazard this closes (item 110): a spec was marked `done` by a
 * backlog-only commit while its actual upgrade commit never merged to `dev`, so
 * the `done` count credited work that was absent from the tree. A cheap
 * ancestry check at close time catches that deterministically.
 *
 * EXEMPTION — code-less items: a spec with no `pr_url` AND no referenced commit
 * ships no code (docs, backlog, policy items), so there is nothing to locate on
 * the branch and the guard passes. This exemption is intentional and is the only
 * way the guard passes without a verified commit; it only ever asserts that code
 * an item CLAIMS to have shipped is actually present on the branch.
 *
 * opts: { repoDir, baseBranch, sha?, isAncestor? } — `sha` overrides the spec's
 * declared anchor (the supervisor passes the merge it just made); `isAncestor`
 * is injectable for tests but defaults to real git against `repoDir`.
 *
 * @returns {{ok:true, exempt?:boolean, sha?:string, reason?:string}
 *          | {ok:false, sha:string|null, message:string}}
 */
function closeGuard(spec, opts = {}) {
  const baseBranch = opts.baseBranch;
  const isAncestor = opts.isAncestor || ((sha, branch) => gitIsAncestor(opts.repoDir, sha, branch));
  const id = spec && spec.id;
  const sha = referencedCommit(spec, opts);

  if (!sha && !(spec && spec.pr_url)) {
    return { ok: true, exempt: true, reason: 'code-less item (no pr_url, no referenced commit)' };
  }
  if (!sha) {
    return {
      ok: false,
      sha: null,
      message: `refusing to close item ${id} to "done": it carries pr_url ${spec.pr_url} but records no landed commit to verify against ${baseBranch}. Record the merged commit as \`commit:\` in the spec frontmatter (or clear pr_url if the item ships no code) before closing.`,
    };
  }
  if (isAncestor(sha, baseBranch)) {
    return { ok: true, sha };
  }
  return {
    ok: false,
    sha,
    message: `refusing to close item ${id} to "done": its referenced code commit ${sha} is not an ancestor of ${baseBranch} — the code is not on the integration branch. Land it (merge its PR/branch into ${baseBranch}) before closing, or clear pr_url/commit if the item ships no code.`,
  };
}

/** Rewrite frontmatter fields of a spec file (status, attempts, pr_url...). */
function updateSpec(specFile, fields) {
  const file = resolveSpecFile(specFile);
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

/**
 * Regenerate the human-readable BACKLOG.md index from spec files, filing any
 * finished spec into completed/ on the way through.
 *
 * The index still covers every item — filing changes where a spec LIVES, not
 * whether it is tracked. Finished work moves to a compact roll-up so the live
 * table stays about what is actually in play.
 */
function regenIndex(dir) {
  const filed = archiveCompleted(dir);
  const specs = loadAll(dir).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const byId = (a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);
  const active = specs.filter((s) => s.status !== 'done');
  const completed = specs.filter((s) => s.status === 'done').sort(byId);

  const rows = active.map((s) => {
    const dor = s.status === 'draft' ? (dorCheck({ ...s, status: 'ready' }).ok ? ' (DoR ok — flip to ready)' : ' (DoR incomplete)') : '';
    const deps = s.depends_on.length ? ` deps:[${s.depends_on.join(',')}]` : '';
    const pr = s.pr_url ? ` [PR](${s.pr_url})` : '';
    return `| ${s.id} | ${s.title} | ${s.status}${dor} | ${s.priority}${deps} |${pr} |`;
  });
  const doneRows = completed.map((s) =>
    `- ${s.id} — ${s.title}${s.pr_url ? ` ([PR](${s.pr_url}))` : ''} · [spec](completed/${path.basename(s.file)})`);

  const conflictNote = filed.conflicts.length
    ? `\n> **Filing conflict** — these exist in BOTH the backlog root and completed/, so neither was moved.\n> That is a duplicate-id symptom; reconcile by hand: ${filed.conflicts.join(', ')}.\n`
    : '';

  const content = `# Backlog

<!-- Generated from spec files by the harness — edit the spec files, not this table. -->
Updated: ${u.dateTimeString()}

Finished specs are filed under \`completed/\`; everything still in play lives at the backlog root.
Both are loaded by the harness, so a live item may depend on a completed one.
${conflictNote}
## In play (${active.length})

| ID | Title | Status | Priority | PR |
|----|-------|--------|----------|----|
${rows.join('\n') || '| — | (nothing in play) | | | |'}

Statuses: draft → ready → in-progress → needs-review → done; blocked needs a human decision (see runs/*-DECISIONS.md).

## Completed (${completed.length})

${doneRows.join('\n') || '_(none yet)_'}
`;
  u.writeFile(path.join(u.backlogDir(dir), 'BACKLOG.md'), content);
  return specs.length;
}

module.exports = { STATUSES, normId, loadAll, parseSpec, dorCheck, runnable, selectForRun, diagnoseStranded, topoSort, referencedCommit, closeGuard, updateSpec, regenIndex, archiveCompleted, completedDir, resolveSpecFile };
