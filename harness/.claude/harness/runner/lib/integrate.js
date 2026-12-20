#!/usr/bin/env node
/**
 * Autonomous integration of a finished item into the base branch.
 *
 * The gap this closes: run-backlog.js parks a finished item at `needs-review`
 * on its own `harness/<id>` branch and moves on. Nothing merges it. Every later
 * item is then cut from a base that lacks its dependencies, so the runner falls
 * back to merging sibling branches into each worktree — which is exactly how
 * a production run once produced a conflict blocker that stalled a whole chain.
 * Integrating continuously means a dependency is usually ALREADY in base by the
 * time a dependent starts, and the sibling-merge path stops being exercised.
 *
 * Transaction model: the base branch is reset to its pre-merge commit unless
 * the merge ends green. A half-integrated base is worse than an unintegrated
 * one, because every subsequent item inherits the damage.
 *
 * Hard rules:
 *   - NEVER integrates into the repo's default branch (main). Base must be an
 *     integration branch; releasing to main stays a human PR.
 *   - NEVER weakens a gate to get green. A gate that stays red abandons the
 *     merge and blocks the item for a decision.
 *   - Push happens LAST, only after green, so nothing unreviewable is published.
 *
 * Zero-dep. The session and gate layers are injectable so tests can drive the
 * whole state machine against real git repos without spending tokens.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const u = require('../../lib/utils');
const gates = require('./gates');
const worktree = require('./worktree');

/** Git refuses concurrent index writes; the runner may be adding a worktree as we merge. */
const GIT_LOCK_RETRIES = 5;
const GIT_LOCK_BACKOFF_MS = 1500;

/** One repair session per integration. If a bounded fix does not land, a human should look. */
const MAX_REPAIR_ATTEMPTS = 1;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * Run a git command, retrying only the "another process holds the lock" case.
 * Any other failure is returned immediately — retrying a real error wastes time
 * and can compound damage.
 */
async function git(repoDir, args, opts = {}) {
  let last = null;
  for (let attempt = 0; attempt <= GIT_LOCK_RETRIES; attempt += 1) {
    last = u.run(`git ${args}`, { cwd: repoDir, timeout: opts.timeout || 120000 });
    if (last.ok) return last;
    if (!/index\.lock|Unable to create|another git process/i.test(last.output)) return last;
    await sleep(GIT_LOCK_BACKOFF_MS * (attempt + 1));
  }
  return last;
}

/**
 * Pass a multi-line commit message to git via a file. A JSON-quoted `-m "…"`
 * reaches git with literal `\n` sequences (live POC: every merge subject read
 * "merge: item 6 — …\n\nIntegrated by…").
 */
async function gitWithMessage(repoDir, argsBefore, message) {
  const file = path.join(os.tmpdir(), `harness-msg-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(file, message.endsWith('\n') ? message : `${message}\n`);
  try { return await git(repoDir, `${argsBefore} -F ${JSON.stringify(file)}`); }
  finally { try { fs.unlinkSync(file); } catch { /* gone */ } }
}

function currentBranch(repoDir) {
  const r = u.run('git rev-parse --abbrev-ref HEAD', { cwd: repoDir });
  return r.ok ? r.output.trim() : null;
}

function headSha(repoDir) {
  const r = u.run('git rev-parse HEAD', { cwd: repoDir });
  return r.ok ? r.output.trim() : null;
}

function conflictedFiles(repoDir) {
  const r = u.run('git diff --name-only --diff-filter=U', { cwd: repoDir });
  return r.ok && r.output ? r.output.split('\n').filter(Boolean) : [];
}

/**
 * Commit the runner's spec/status churn so it cannot collide with the merge.
 * The runner rewrites spec frontmatter continuously in the main worktree; a
 * merge that touches those paths would otherwise refuse to start.
 */
async function commitBookkeeping(repoDir, message) {
  const dirty = u.run('git status --porcelain -- .claude', { cwd: repoDir });
  if (!dirty.ok || !dirty.output.trim()) return false;
  await git(repoDir, 'add .claude');
  const res = await gitWithMessage(repoDir, 'commit -q', message);
  return res.ok;
}

function mergeCommitMessage(spec) {
  return [
    `merge: item ${spec.id} — ${spec.title}`,
    '',
    `Integrated by the sprint runner after gates passed on the merged tree.`,
    `Backlog item ${spec.id}.`,
  ].join('\n');
}

// ---------- session prompts ----------

function conflictPrompt(spec, files, baseBranch) {
  return `You are resolving a git merge conflict during an UNATTENDED integration. No human is available.

Merging branch \`${worktree.branchFor(spec.id)}\` (backlog item ${spec.id} — ${spec.title}) into \`${baseBranch}\`.
The merge stopped with conflicts in:
${files.map((f) => `  - ${f}`).join('\n')}

Your job is to produce the resolution a careful reviewer would have written.

RULES — these are not negotiable:
- Preserve BOTH sides' intent. A conflict between two completed items means two features must coexist; deleting one side's behaviour to make the file compile is a silent regression, not a resolution.
- Prefer the shared abstraction over a copy. If both sides introduced their own version of the same helper/constant/type, keep ONE canonical definition and point both call sites at it.
- Never delete, skip, or weaken a test to make the tree green. If both sides changed the same test, the resolution keeps both assertions.
- Do not refactor anything the conflict did not force you to touch.
- If the two sides encode genuinely INCOMPATIBLE product decisions and no resolution preserves both, do NOT guess: leave the conflict, and report blocked.

Steps:
1. Read each conflicted file and understand what each side was doing (\`git log --oneline ${baseBranch}..${worktree.branchFor(spec.id)}\` explains the incoming side).
2. Edit each file to a coherent resolution — no conflict markers left anywhere.
3. \`git add\` the resolved files. Do NOT commit; the supervisor commits the merge.
4. Verify no markers survive: \`grep -rn '<<<<<<<\\|>>>>>>>' <the files you touched>\`.

Report your outcome by writing .claude-harness-result.json in the repo root:
- Resolved: {"status":"completed","summary":"<per file: what each side wanted and how you kept both>"}
- Irreconcilable: {"status":"blocked","summary":"<what you tried>","blocker":{"decision_needed":"<the product question>","options":["<A + trade-off>","<B + trade-off>"],"recommendation":"<your pick and why>"}}`;
}

function repairPrompt(spec, gateResult, baseBranch) {
  const failures = gateResult.results
    .filter((r) => !r.ok)
    .map((r) => `### ${r.name} (\`${r.cmd}\`)\n${r.tail}`)
    .join('\n\n');
  return `You are repairing a FAILED verification gate during an UNATTENDED integration. No human is available.

Backlog item ${spec.id} — ${spec.title} was just merged into \`${baseBranch}\`. The merge itself succeeded, but the gates on the merged tree are red:

${failures}

This is almost always an INTEGRATION failure, not a defect in the item: the item was green on its own branch, and something else that landed in \`${baseBranch}\` meanwhile interacts with it (a renamed export, a changed shared type, two items editing one component, a test asserting the old shape).

RULES — these are not negotiable:
- NEVER weaken, skip, delete, or \`.skip\`/\`.only\` a test, and never loosen a lint/type rule, to get green. If the only way to pass is to lower a gate, the correct outcome is blocked.
- Fix the integration seam, not the symptom. If two items diverged on a shared contract, make ONE contract and move both call sites onto it.
- Keep the diff minimal and in the failing area. No drive-by refactors.
- A failure that is genuinely pre-existing on \`${baseBranch}\` and unrelated to this item is NOT yours to fix — report it in your summary and mark completed only if you verified it fails identically without this item's changes.

Steps:
1. Reproduce the failing gate, scoped to the failing area (do not run the full suite repeatedly).
2. Fix the seam. Re-run the scoped check until green.
3. Commit with a conventional message explaining the integration seam you repaired.

Report your outcome by writing .claude-harness-result.json in the repo root:
- Fixed: {"status":"completed","summary":"<the seam, the fix, the evidence>"}
- Cannot fix without lowering a gate: {"status":"blocked","summary":"<what you tried>","blocker":{"decision_needed":"<the question>","options":["<A>","<B>"],"recommendation":"<pick + why>"}}`;
}

// ---------- the integration state machine ----------

/**
 * Integrate one needs-review item into the base branch.
 *
 * deps (injectable for tests): { runGates, runSession, log }
 * @returns {Promise<{id, status:'integrated'|'blocked'|'skipped', reason?, blocker?, gates?}>}
 */
async function integrateItem(repoDir, spec, cfg, deps = {}) {
  const runGatesFn = deps.runGates || gates.runGates;
  const runSession = deps.runSession || null;
  const log = deps.log || (() => {});
  const baseBranch = cfg.base_branch;
  const branch = worktree.branchFor(spec.id);

  // --- guards ---------------------------------------------------------
  const defaultBranch = u.defaultBranch(repoDir);
  if (!baseBranch || baseBranch === defaultBranch) {
    return { id: spec.id, status: 'skipped', reason: `refusing to integrate into the default branch (${defaultBranch}) — base must be an integration branch` };
  }
  if (currentBranch(repoDir) !== baseBranch) {
    return { id: spec.id, status: 'skipped', reason: `${repoDir} is not on ${baseBranch}` };
  }
  if (!worktree.branchExists(repoDir, branch)) {
    return { id: spec.id, status: 'skipped', reason: `no branch ${branch}` };
  }
  if (worktree.commitsAhead(repoDir, branch, baseBranch) === 0) {
    // Already contained in base — the item is integrated by definition.
    return { id: spec.id, status: 'integrated', reason: 'already contained in base' };
  }

  await commitBookkeeping(repoDir, `chore(backlog): status churn before integrating item ${spec.id}`);
  const baseHead = headSha(repoDir);

  /** Undo everything this function did to base. The only safe failure exit. */
  const rollback = async () => {
    await git(repoDir, 'merge --abort');
    await git(repoDir, `reset --hard ${baseHead}`);
  };

  // --- merge ----------------------------------------------------------
  log(`[integrate] ${spec.id}: merging ${branch} into ${baseBranch}`);
  let merge = await gitWithMessage(repoDir, `merge --no-ff ${branch}`, mergeCommitMessage(spec));

  if (!merge.ok) {
    const files = conflictedFiles(repoDir);
    if (!files.length) {
      await rollback();
      return { id: spec.id, status: 'blocked', reason: `merge failed with no conflicts to resolve: ${merge.output.slice(0, 400)}` };
    }
    if (!runSession) {
      await rollback();
      return { id: spec.id, status: 'blocked', reason: `conflicts in ${files.join(', ')} and no resolver available` };
    }
    log(`[integrate] ${spec.id}: ${files.length} conflicted file(s) — resolving`);
    const res = await runSession({
      prompt: conflictPrompt(spec, files, baseBranch),
      cwd: repoDir,
      label: `${spec.id}:conflict`,
    });
    if (!res || res.status !== 'completed' || conflictedFiles(repoDir).length) {
      await rollback();
      return {
        id: spec.id,
        status: 'blocked',
        reason: `unresolved merge conflict in ${files.join(', ')}`,
        blocker: (res && res.blocker) || {
          decision_needed: `Item ${spec.id} conflicts with ${baseBranch} in ${files.join(', ')} and the resolution is not mechanical.`,
          options: [
            'Resolve by hand on the base branch, preserving both items\' behaviour.',
            `Rebuild item ${spec.id} on top of the current ${baseBranch} and re-run it.`,
          ],
          recommendation: 'Resolve once on the base branch — every later dependent inherits this same conflict otherwise.',
        },
      };
    }
    // The resolver staged its fix; commit the merge itself.
    const commit = await git(repoDir, `commit -q --no-edit`);
    if (!commit.ok) {
      await rollback();
      return { id: spec.id, status: 'blocked', reason: `could not commit the resolved merge: ${commit.output.slice(0, 300)}` };
    }
  }

  // --- dependencies the merge brought in ------------------------------
  // Must happen BEFORE gates: an item that adds a package leaves the base
  // worktree's node_modules stale, and every consumer of it fails to resolve.
  const changed = u.run(`git diff --name-only ${baseHead}..HEAD`, { cwd: repoDir });
  const installs = (deps.syncDependencies || gates.syncDependencies)(
    repoDir,
    changed.ok ? changed.output.split('\n').filter(Boolean) : [],
  );
  for (const i of installs) {
    log(`[integrate] ${spec.id}: ${i.cmd} in ${i.dir} — ${i.ok ? 'ok' : 'FAILED'}`);
  }
  const badInstall = installs.find((i) => !i.ok);
  if (badInstall) {
    await rollback();
    return { id: spec.id, status: 'blocked', reason: `dependency install failed in ${badInstall.dir}: ${badInstall.tail.slice(0, 300)}` };
  }

  // --- gates on the MERGED tree ---------------------------------------
  log(`[integrate] ${spec.id}: running gates on the merged tree`);
  let gateResult = runGatesFn(repoDir);

  for (let attempt = 0; !gateResult.ok && attempt < MAX_REPAIR_ATTEMPTS && runSession; attempt += 1) {
    log(`[integrate] ${spec.id}: gates red (${gateResult.failed.join(', ')}) — attempting repair`);
    const res = await runSession({
      prompt: repairPrompt(spec, gateResult, baseBranch),
      cwd: repoDir,
      label: `${spec.id}:repair`,
    });
    if (!res || res.status !== 'completed') break;
    gateResult = runGatesFn(repoDir);
  }

  if (!gateResult.ok) {
    await rollback();
    return {
      id: spec.id,
      status: 'blocked',
      reason: `gates red after merge: ${gates.summarize(gateResult)}`,
      gates: gateResult,
      blocker: {
        decision_needed: `Item ${spec.id} is green on its own branch but turns ${gateResult.failed.join(' + ')} red when merged into ${baseBranch}, and a bounded repair did not fix it without lowering a gate.`,
        options: [
          'Fix the integration seam by hand on the base branch.',
          `Re-run item ${spec.id} against the current ${baseBranch} so it is built on what actually landed.`,
        ],
        recommendation: 'Re-run the item against current base — the item was written against a base that has since moved.',
      },
    };
  }

  log(`[integrate] ${spec.id}: green (${gates.summarize(gateResult)})`);
  return { id: spec.id, status: 'integrated', gates: gateResult, mergedAt: headSha(repoDir) };
}

/** Publish the integration branch. Last step, and only ever the base branch. */
async function pushBase(repoDir, cfg) {
  const defaultBranch = u.defaultBranch(repoDir);
  if (cfg.base_branch === defaultBranch) return { ok: false, output: 'refusing to push the default branch' };
  if (!u.run('git remote get-url origin', { cwd: repoDir }).ok) return { ok: false, output: 'no origin remote — integrated locally only' };
  return git(repoDir, `push origin ${cfg.base_branch}`, { timeout: 180000 });
}

module.exports = { integrateItem, pushBase, git, conflictedFiles, commitBookkeeping };
