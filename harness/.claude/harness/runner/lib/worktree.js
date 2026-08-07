#!/usr/bin/env node
/**
 * Git worktree lifecycle for isolated backlog-item execution.
 * Each item runs in its own worktree on branch harness/<id>; main is never touched.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../../lib/utils');

function worktreeRoot(repoDir, configured) {
  if (configured && configured !== 'auto') return path.resolve(repoDir, configured);
  return path.join(path.dirname(repoDir), '.harness-worktrees', path.basename(repoDir));
}

function branchNameFor(id, repoDir) {
  let name = `harness/${id}`;
  let n = 2;
  while (u.run(`git show-ref --verify --quiet refs/heads/${name}`, { cwd: repoDir }).ok) {
    name = `harness/${id}-${n++}`;
  }
  return name;
}

/** Create worktree for an item. Returns {ok, path, branch, error}. */
function create(repoDir, id, baseBranch, configuredRoot) {
  const root = worktreeRoot(repoDir, configuredRoot);
  u.ensureDir(root);
  const wtPath = path.join(root, id);
  if (fs.existsSync(wtPath)) {
    return { ok: false, error: `worktree path already exists: ${wtPath} (orphan from a crashed run? remove it or run with --clean-orphans)` };
  }
  const branch = branchNameFor(id, repoDir);
  const r = u.run(`git worktree add ${JSON.stringify(wtPath)} -b ${branch} ${baseBranch}`, { cwd: repoDir, timeout: 120000 });
  if (!r.ok) return { ok: false, error: r.output };
  return { ok: true, path: wtPath, branch };
}

/** Remove a worktree (keeps its branch, which the PR references). */
function remove(repoDir, wtPath) {
  const r = u.run(`git worktree remove --force ${JSON.stringify(wtPath)}`, { cwd: repoDir, timeout: 60000 });
  if (!r.ok) u.run(`git worktree prune`, { cwd: repoDir });
  return r.ok;
}

/** List harness worktrees that exist on disk (potential orphans). */
function listOrphans(repoDir, configuredRoot) {
  const root = worktreeRoot(repoDir, configuredRoot);
  try {
    return fs.readdirSync(root).map((d) => path.join(root, d))
      .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
  } catch { return []; }
}

module.exports = { create, remove, listOrphans, worktreeRoot };
