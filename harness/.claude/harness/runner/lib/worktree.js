#!/usr/bin/env node
/**
 * Git worktree lifecycle for isolated backlog-item execution.
 *
 * Branch names are DETERMINISTIC (harness/<id>) so a retry or a re-queued item
 * resumes from the branch's tip instead of rebuilding from zero — losing a
 * failed session's work was the single most expensive failure mode observed
 * in long unattended runs. Main is never touched.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../../lib/utils');

function worktreeRoot(repoDir, configured) {
  if (configured && configured !== 'auto') return path.resolve(repoDir, configured);
  return path.join(path.dirname(repoDir), '.harness-worktrees', path.basename(repoDir));
}

function branchFor(id) { return `harness/${id}`; }

function branchExists(repoDir, branch) {
  return u.run(`git show-ref --verify --quiet refs/heads/${branch}`, { cwd: repoDir }).ok;
}

/** Number of commits `branch` is ahead of `base`. 0 on any error. */
function commitsAhead(repoDir, branch, base) {
  const r = u.run(`git rev-list --count ${base}..${branch}`, { cwd: repoDir });
  return r.ok ? (parseInt(r.output, 10) || 0) : 0;
}

/**
 * Create the worktree for an item. Reuses the item's existing branch when one
 * exists (resume semantics); otherwise branches fresh off baseBranch.
 * Returns {ok, path, branch, reusedBranch, resumed, error}.
 */
function create(repoDir, id, baseBranch, configuredRoot) {
  const root = worktreeRoot(repoDir, configuredRoot);
  u.ensureDir(root);
  const wtPath = path.join(root, id);
  if (fs.existsSync(wtPath)) {
    return { ok: false, error: `worktree path already exists: ${wtPath} (crash residue — boot reconciliation should have cleared it; inspect or use --clean-orphans)` };
  }
  const branch = branchFor(id);
  const reusedBranch = branchExists(repoDir, branch);
  const cmd = reusedBranch
    ? `git worktree add ${JSON.stringify(wtPath)} ${branch}`
    : `git worktree add ${JSON.stringify(wtPath)} -b ${branch} ${baseBranch}`;
  const r = u.run(cmd, { cwd: repoDir, timeout: 120000 });
  if (!r.ok) return { ok: false, error: r.output };
  return {
    ok: true,
    path: wtPath,
    branch,
    reusedBranch,
    resumed: reusedBranch && commitsAhead(repoDir, branch, baseBranch) > 0,
  };
}

/**
 * Preserve any uncommitted work in a worktree as a commit on its branch.
 * Returns true if a commit was made. Never throws.
 */
function commitWip(wtPath, message) {
  const status = u.run('git status --porcelain', { cwd: wtPath });
  if (!status.ok || !status.output) return false;
  const r = u.run(
    `git add -A && git -c user.email=harness@local -c user.name=harness commit -m ${JSON.stringify(message)}`,
    { cwd: wtPath, timeout: 60000 }
  );
  return r.ok;
}

/** Remove a worktree (its branch — and any WIP commit on it — survives). */
function remove(repoDir, wtPath) {
  const r = u.run(`git worktree remove --force ${JSON.stringify(wtPath)}`, { cwd: repoDir, timeout: 60000 });
  if (!r.ok) u.run('git worktree prune', { cwd: repoDir });
  return r.ok;
}

/** Worktree dirs on disk under our root (crash residue candidates). */
function listOrphans(repoDir, configuredRoot) {
  const root = worktreeRoot(repoDir, configuredRoot);
  try {
    return fs.readdirSync(root).map((d) => path.join(root, d))
      .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
  } catch { return []; }
}

module.exports = { create, remove, listOrphans, worktreeRoot, branchFor, branchExists, commitsAhead, commitWip };
