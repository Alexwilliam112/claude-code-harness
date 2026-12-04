#!/usr/bin/env node
/**
 * The BUILDER — executes ready backlog items in isolated git worktrees via
 * headless Claude Code sessions, K at a time. It is the build stage of the
 * sprint runner (supervise.js), which spawns it, integrates what it finishes,
 * decides what it blocks, and respawns it while work remains. Run it directly
 * only for --dry-run inspection; /sprint is the entry point.
 *
 * Hard rules: never touches the default branch, never lowers a gate, never
 * waits on a human — blockers go to runs/<date>-DECISIONS.md and the run
 * moves on. Work is never thrown away: every failed/interrupted attempt is
 * WIP-committed to the item's branch and the next attempt resumes from it.
 *
 * Resilience (ported from a battle-tested production queue runner):
 *   boot reconciliation of crash residue - deterministic resume branches -
 *   dependency branches merged into a dependent item before it starts -
 *   real retries (max_attempts) - rate-limit backoff that doesn't consume
 *   attempts - circuit breaker on consecutive hard failures - completion
 *   validation + leftover auto-commit - completion watchdog - SIGINT/SIGTERM
 *   cleanup - stranded-item diagnosis - live narration.
 * Token discipline: per-run + per-item model/effort, run_budget_usd ceiling,
 *   efficiency contract in the prompt (scoped tests, no re-running green
 *   checks, no gold-plating).
 *
 * Usage:
 *   node run-backlog.js [--max-items N] [--concurrency K] [--only IDS]
 *                       [--budget USD] [--dry-run] [--clean-orphans] [--quiet]
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../lib/utils');
const { loadProfile, summarize } = require('../lib/detect');
const { loadManifest, rigor, loadRunnerConfig, resolveBaseBranch } = require('../lib/manifest');
const backlog = require('./lib/backlog');
const worktree = require('./lib/worktree');
const headless = require('./lib/headless');
const graph = require('../lib/graph');
const { pool } = require('./lib/pool');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const FLAGS = ['--max-items', '--concurrency', '--only', '--budget', '--deps-integrated', '--dry-run', '--clean-orphans', '--quiet'];
const VALUE_FLAGS = ['--max-items', '--concurrency', '--only', '--budget'];

const USAGE = `Usage: node run-backlog.js [--max-items N] [--concurrency K] [--only IDS] [--budget USD] [--dry-run] [--clean-orphans] [--quiet]

  --max-items N      how many ready items this run may take (default: runner.json)
  --concurrency K    how many run at once (default: runner.json)
  --only IDS         restrict the run to these comma-separated item ids (their
                     dependencies must already be done/needs-review or listed too)
  --budget USD       spend ceiling for this batch (the sprint runner passes what is left)
  --deps-integrated  start an item only once every dependency is \`done\` (merged into the
                     base branch); wait for in-flight dependencies instead of merging
                     their branches (the sprint runner passes this)
  --dry-run          print the selection and the first item's prompt, run nothing
  --clean-orphans    remove leftover worktrees before starting (branches survive)
  --quiet            suppress live session narration

This command SPENDS MONEY and writes commits. There is no confirmation prompt —
use --dry-run first, and normally launch through /sprint. Never pipe it through head/grep: killing it on
SIGPIPE orphans its sessions with no timeout and no result reconciliation.`;

// An unrecognized flag must never fall through to a live run: `--help` once
// launched a real 15-item run because unknown args were silently ignored.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const unknown = process.argv.slice(2).filter((a, i, args) =>
  a.startsWith('-') ? !FLAGS.includes(a) : !VALUE_FLAGS.includes(args[i - 1]));
if (unknown.length) {
  console.error(`Unknown argument(s): ${unknown.join(', ')}\n\n${USAGE}`);
  process.exit(2);
}

const ONLY_IDS = (arg('--only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const DRY_RUN = process.argv.includes('--dry-run');
const DEPS_INTEGRATED = process.argv.includes('--deps-integrated');
const CLEAN_ORPHANS = process.argv.includes('--clean-orphans');
const QUIET = process.argv.includes('--quiet');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- model tier ----------

/** Resolve a spec's model_tier ("opus high", "sonnet low", "opus max"…) to CLI flags. */
function resolveModelTier(tier, cfg) {
  const fallback = { model: cfg.model, effort: cfg.effort };
  if (!tier || typeof tier !== 'string') return fallback;
  const lower = tier.toLowerCase().trim();
  if (!lower || lower.startsWith('n/a')) return fallback;
  let model = fallback.model;
  // Exact model IDs (bump deliberately when new versions ship). Model policy:
  // never haiku — a 'haiku' tier is promoted to sonnet rather than honoured.
  if (/\bfable\b/.test(lower)) model = 'claude-fable-5-2';
  else if (/\bopus\b/.test(lower)) model = 'claude-opus-5-5';
  else if (/\b(sonnet|haiku)\b/.test(lower)) model = 'claude-sonnet-5-5';
  let effort = fallback.effort;
  if (/\bxhigh\b/.test(lower)) effort = 'xhigh';
  else if (/\bmax\b/.test(lower)) effort = 'max';
  else if (/\bhigh\b/.test(lower)) effort = 'high';
  else if (/\bmedium\b/.test(lower)) effort = 'medium';
  else if (/\blow\b/.test(lower)) effort = 'low';
  return { model, effort };
}

// ---------- prompt ----------

function buildPrompt({ spec, profile, manifest, tier, cfg, branch, resumed, integrated = [], graphBlock = '' }) {
  const gates = [];
  const c = profile.commands || {};
  if (c.typecheck) gates.push(`typecheck: ${c.typecheck}`);
  if (c.lint) gates.push(`lint: ${c.lint}`);
  if (c.test) gates.push(`tests (SCOPED — see efficiency contract): ${c.test}`);
  if (c.build) gates.push(`build: ${c.build}`);
  if (tier === 'full' && c.e2e) gates.push(`e2e (touched flows only): ${c.e2e}`);

  return `You are an autonomous engineer executing ONE backlog item in an UNATTENDED run. No human is available — never wait for input.
${resumed ? `
## RESUMED ATTEMPT
A previous session's work on this item is already on this branch (possibly as a "wip(...)" commit). Do NOT start from scratch and do NOT discard it. First assess what exists (git log, git diff against the base, run the scoped checks), then fix/complete/land it. Only rebuild a piece if it is genuinely unsalvageable — and say so in a commit message.
` : ''}
${integrated.length ? `
## Your dependencies are already integrated
The runner merged these completed dependency branches into ${branch} before starting you: ${integrated.join(', ')}. Their code IS present in this worktree — read it, build on it, and treat its APIs as fixed. Do NOT re-implement it, and do NOT conclude the item is blocked on missing prerequisites without first looking for them on disk.
If what you find genuinely contradicts your spec (a dependency shipped a different contract than your acceptance criteria assume), that is a real blocker — report it as one with the specific contradiction, rather than papering over it.
` : ''}
## Working rules (non-negotiable)
- You are in an isolated git worktree on branch ${branch}. Work ONLY here. Never checkout, merge, or push any other branch — your dependencies are integrated for you before you start, so if something you depend on seems missing, report it blocked instead of merging a sibling branch yourself. Never push to the default branch.
- No deploys, no destructive operations, no dependency major-version upgrades unless the spec explicitly says so. Never touch secrets or production config.
- If you hit a decision you are not authorized to make, or a gate you cannot pass after honest attempts: STOP working the item and report it as blocked (see Completion). Do NOT lower or skip gates to force a pass.

## Efficiency contract (priority 1 is finishing, priority 2 is quality, tokens are finite)
- NEVER re-run a check (typecheck/lint/build/test) that already ran green unless the code changed after that run — cite the earlier run instead.
- SCOPE test runs to the code this item touches: pass path filters to the test command where the framework supports it. Do NOT run or gate on the repo's FULL suite unless the spec demands it. A failure OUTSIDE your touched area counts only if it reproduces in isolation; if real but out of scope, note it in your result summary instead of fixing it here.
- All commands must run non-interactively and EXIT on their own (CI=true, no watch mode, no dev servers) — a hanging process burns the whole session.
- Long command output: pipe through \`| tail -40\` — full logs waste your context.
- If you delegate to subagents, keep their briefs and reports terse: verdict + findings, not narrative.
- Do not gold-plate beyond the spec's scope. Ship the acceptance criteria, nothing more.

## Project context
${manifest.exists ? `Architecture manifest (.claude/ARCHITECTURE.md):\n${manifest.body.slice(0, 3000)}` : 'No architecture manifest.'}
Rigor tier: ${tier}
Detected profile:
${summarize(profile)}
${graphBlock ? `
${graphBlock}
` : ''}
## The backlog item
${spec.body}

## Definition of done (ALL required)
1. Every checkbox under "Acceptance criteria" demonstrably satisfied — list the evidence per criterion.
2. Regression guard respected: nothing listed there breaks.
3. Gates green:
${gates.map((g) => `   - ${g}`).join('\n') || '   - (no toolchain gates detected — at minimum, exercise the change manually and describe the evidence)'}
4. Self-review done: re-read your full diff for correctness bugs, security issues (secrets, injection, authz), and debug artifacts. Fix what you find, re-run only the affected gates.
5. Work committed on ${branch} in small conventional commits.
${cfg.create_pr ? `6. Open a PR: \`gh pr create\` with a summary, test evidence, and reference to backlog item ${spec.id}. If gh or a remote is unavailable, skip the PR and note it.` : ''}

## Completion (MANDATORY last step — nothing after this)
Write the file .claude-harness-result.json (worktree root, valid JSON only):
- Completed: {"status":"completed","summary":"<what shipped + evidence per acceptance criterion>","pr_url":"<url or null>","gates":{"test":"pass","lint":"pass"}}
- Blocked:   {"status":"blocked","summary":"<what you tried>","blocker":{"decision_needed":"<the specific question for the human>","options":["<option A + trade-off>","<option B + trade-off>"],"recommendation":"<your pick and why>"}}
This file is how the runner reads your outcome — without it the item is treated as failed. Write it as your FINAL action.`;
}

// ---------- decisions & journal ----------

function appendDecisions(repoDir, blocked) {
  if (!blocked.length) return null;
  const stamp = u.dateString();
  const file = path.join(u.runsDir(repoDir), `${stamp}-DECISIONS.md`);
  const lines = [];
  if (!u.exists(file)) {
    lines.push(`# Decisions needed — ${stamp}`, '',
      'Answer each, append the answer to the item spec, flip the item back to `ready` (reset `attempts: 0`). `/sprint-review` walks through this file.', '');
  }
  for (const b of blocked) {
    lines.push(`## ${b.id}${b.title ? ` — ${b.title}` : ''}`);
    if (b.summary) lines.push(`What was tried: ${b.summary}`);
    lines.push(`**Decision needed:** ${b.blocker.decision_needed}`);
    for (const opt of b.blocker.options || []) lines.push(`- option: ${opt}`);
    if (b.blocker.recommendation) lines.push(`**Agent recommendation:** ${b.blocker.recommendation}`);
    lines.push('');
  }
  u.appendFile(file, lines.join('\n') + '\n');
  return file;
}

// ---------- boot reconciliation ----------

/**
 * Repair crash residue before selecting work. A spec left "in-progress" with
 * no live runner is residue from a dead session. Reconcile against evidence:
 * a result file in its worktree wins; otherwise preserve WIP on the branch
 * and hand the item back to the queue.
 */
function reconcileCrashResidue(repoDir, cfg) {
  const residue = backlog.loadAll(repoDir).filter((s) => s.status === 'in-progress');
  const blocked = [];
  for (const spec of residue) {
    const wtPath = path.join(worktree.worktreeRoot(repoDir, cfg.worktree_root), spec.id);
    let disposition = 'released to ready (no session evidence)';
    if (fs.existsSync(wtPath)) {
      const result = headless.readResultFile(wtPath);
      try { fs.unlinkSync(path.join(wtPath, headless.RESULT_FILE)); } catch { /* none */ }
      if (result && result.status === 'completed') {
        worktree.commitWip(wtPath, `chore(${spec.id}): auto-commit leftovers (crash recovery)`);
        worktree.remove(repoDir, wtPath);
        backlog.updateSpec(spec.file, { status: 'needs-review', pr_url: result.pr_url || undefined });
        console.log(`[reconcile] ${spec.id}: completed result found in dead session -> needs-review`);
        continue;
      }
      if (result && result.status === 'blocked') {
        worktree.commitWip(wtPath, `wip(${spec.id}): crash recovery`);
        worktree.remove(repoDir, wtPath);
        backlog.updateSpec(spec.file, { status: 'blocked' });
        blocked.push({ id: spec.id, title: spec.title, summary: result.summary, blocker: result.blocker || { decision_needed: 'blocked result recovered from a crashed run — see branch ' + worktree.branchFor(spec.id) } });
        console.log(`[reconcile] ${spec.id}: blocked result found in dead session -> blocked (DECISIONS updated)`);
        continue;
      }
      worktree.commitWip(wtPath, `wip(${spec.id}): crash recovery — work preserved for resume`);
      worktree.remove(repoDir, wtPath);
      disposition = 'WIP preserved on branch; released to ready for resume';
    }
    backlog.updateSpec(spec.file, { status: 'ready' });
    console.log(`[reconcile] ${spec.id}: in-progress residue -> ${disposition}`);
  }
  appendDecisions(repoDir, blocked);
  // Fresh run grants fresh budgets: attempt counters on runnable items are
  // residue of a previous night or a human revival.
  for (const spec of backlog.loadAll(repoDir)) {
    if (spec.status === 'ready' && spec.attempts > 0) {
      backlog.updateSpec(spec.file, { attempts: 0 });
      console.log(`[reconcile] ${spec.id}: attempt counter reset for this run`);
    }
  }
}

// ---------- per-item execution ----------

async function executeItem(spec, ctx) {
  const { repoDir, cfg, profile, manifest, baseBranch } = ctx;
  const tier = spec.rigor_override || ctx.tier;
  const sessionCfg = resolveModelTier(spec.model_tier, cfg);
  const startedAt = Date.now();
  let itemCost = 0;
  // Items run concurrently and yield at every session `await`. Buffer this
  // item's journal lines in a private array and splice the whole contiguous
  // block into ctx.journal atomically at the end — pushing line-by-line into
  // the shared array interleaves items (each summary landed under the NEXT
  // item's heading). Registered in ctx.openEntries so a signal-interrupt can
  // still flush the trail of items in flight.
  const entry = [];
  ctx.openEntries.set(spec.id, entry);
  entry.push(`\n### ${spec.id} — ${spec.title}\n- started: ${u.dateTimeString()} | model: ${sessionCfg.model}/${sessionCfg.effort}${spec.model_tier ? ` (tier: ${spec.model_tier})` : ''}`);

  let attempts = spec.attempts;
  let outcome = null;

  while (!outcome) {
    // Circuit breaker: repeated hard failures across items indicate a systemic
    // problem (provider outage, broken base) — cool down instead of burning
    // the rest of the queue.
    if (ctx.consecutiveFailures >= cfg.circuit_breaker_threshold) {
      entry.push(`- circuit breaker open (${ctx.consecutiveFailures} consecutive failures) — cooling down ${cfg.circuit_breaker_sleep_minutes} min`);
      console.log(`[breaker] ${cfg.circuit_breaker_threshold} consecutive hard failures — sleeping ${cfg.circuit_breaker_sleep_minutes} min before continuing.`);
      await sleep(cfg.circuit_breaker_sleep_minutes * 60000);
      ctx.consecutiveFailures = 0;
    }

    // Run budget: don't START another attempt past the ceiling.
    if (cfg.run_budget_usd && ctx.spentUsd >= cfg.run_budget_usd) {
      backlog.updateSpec(spec.file, { status: 'ready' });
      entry.push(`- deferred: run budget ($${cfg.run_budget_usd}) exhausted before this attempt — item stays ready for the next run`);
      outcome = { id: spec.id, status: 'deferred', reason: 'run budget exhausted' };
      break;
    }

    attempts += 1;
    backlog.updateSpec(spec.file, { status: 'in-progress', attempts });

    const wt = worktree.create(repoDir, spec.id, baseBranch, cfg.worktree_root);
    if (!wt.ok) {
      backlog.updateSpec(spec.file, { status: 'blocked' });
      entry.push(`- FAILED to create worktree: ${wt.error}`);
      outcome = { id: spec.id, status: 'blocked', blocker: { decision_needed: `Worktree creation failed: ${wt.error}`, options: [], recommendation: null } };
      break;
    }
    ctx.activeWork.set(spec.id, { wtPath: wt.path, specFile: spec.file });
    if (wt.resumed) entry.push(`- attempt ${attempts}: resuming from branch ${wt.branch} (prior work preserved)`);

    // The pool gates an item until its dependencies reach needs-review, but
    // that work sits on sibling harness/<id> branches — base never receives
    // it. Integrate those branches here so the item actually has the code its
    // spec builds on, instead of each session discovering the gap and either
    // blocking or hand-merging siblings under its own item's name.
    const depBranches = spec.depends_on
      .map((d) => worktree.branchFor(d))
      .filter((b) => worktree.branchExists(repoDir, b) && worktree.commitsAhead(repoDir, b, baseBranch) > 0);
    const merge = depBranches.length
      ? worktree.mergeDependencies(wt.path, depBranches)
      : { merged: [], conflicted: [] };
    if (merge.merged.length) entry.push(`- integrated dependency branches: ${merge.merged.join(', ')}`);
    if (merge.conflicted.length) {
      // Resolving a cross-item conflict is a human call, not an unattended one.
      worktree.remove(repoDir, wt.path);
      ctx.activeWork.delete(spec.id);
      backlog.updateSpec(spec.file, { status: 'blocked' });
      const question = `Dependency branch(es) ${merge.conflicted.join(', ')} conflict with ${wt.branch} and cannot be merged automatically, so this item cannot start against its own foundation.`;
      entry.push(`- outcome: BLOCKED — ${question}`);
      outcome = {
        id: spec.id,
        status: 'blocked',
        blocker: {
          decision_needed: question,
          options: [
            'Review and merge the dependency branches into the base branch by hand, resolving the conflict once, then re-queue this item.',
            `Resolve the conflict directly on ${wt.branch} and re-run the item, accepting that its diff then carries the resolution.`,
          ],
          recommendation: 'Resolve it once on the base branch — a conflict between two completed items is an integration decision that every later dependent will otherwise hit again.',
        },
        costUsd: itemCost,
      };
      break;
    }

    // A resumed branch may carry a stale result file from a preserved attempt —
    // scrub it, or the watchdog would treat the new session as instantly done.
    try { fs.unlinkSync(path.join(wt.path, headless.RESULT_FILE)); } catch { /* none */ }

    const prompt = buildPrompt({ spec, profile, manifest, tier, cfg, branch: wt.branch, resumed: wt.resumed, integrated: merge.merged, graphBlock: ctx.graphBlock });
    const session = await headless.runSession({
      claudeBin: cfg.claude_bin,
      prompt,
      cwd: wt.path,
      timeoutMs: cfg.per_item_timeout_minutes * 60000,
      maxTurns: cfg.per_item_max_turns,
      allowedTools: cfg.allowed_tools,
      model: sessionCfg.model,
      effort: sessionCfg.effort,
      narrate: cfg.narrate && !QUIET,
      label: spec.id,
      watchdogGraceMs: (cfg.watchdog_grace_seconds || 90) * 1000,
      watchdogPollMs: (cfg.watchdog_poll_seconds || 30) * 1000,
    });
    itemCost += session.costUsd;
    ctx.spentUsd += session.costUsd;

    const result = headless.readResultFile(wt.path);
    // Consume the result file immediately: it must never be committed as a
    // "leftover" (that fakes commits-ahead) or ride along on a resume branch.
    try { fs.unlinkSync(path.join(wt.path, headless.RESULT_FILE)); } catch { /* none */ }
    const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);
    entry.push(`- attempt ${attempts}: ${session.timedOut ? 'TIMED OUT' : session.finishedByWatchdog ? 'finished (watchdog-terminated)' : `exit ${session.exitCode}`}, ${session.numTurns} turns, $${session.costUsd.toFixed(2)}, ${minutes}min total`);

    if (result && result.status === 'completed') {
      // Completion validation: a "completed" with an empty branch is hollow.
      worktree.commitWip(wt.path, `chore(${spec.id}): auto-commit leftovers`);
      const ahead = worktree.commitsAhead(repoDir, wt.branch, baseBranch);
      if (ahead > 0) {
        ctx.activeWork.delete(spec.id);
        worktree.remove(repoDir, wt.path);
        backlog.updateSpec(spec.file, { status: 'needs-review', pr_url: result.pr_url || undefined });
        entry.push(`- outcome: needs-review (${ahead} commits)${result.pr_url ? ` — ${result.pr_url}` : ''}`);
        entry.push(`- summary: ${String(result.summary || '').slice(0, 500)}`);
        ctx.consecutiveFailures = 0;
        ctx.succeeded.add(spec.id);
        outcome = { id: spec.id, status: 'needs-review', pr_url: result.pr_url, costUsd: itemCost };
        break;
      }
      entry.push(`- hollow completion: result says completed but branch has no commits — treating as a stall`);
      // fall through to the shared hard-failure handling below
    } else if (result && result.status === 'blocked') {
      // A deliberate agent decision — retrying without new information is
      // token burn. Preserve work, park it for the human.
      worktree.commitWip(wt.path, `wip(${spec.id}): blocked — work preserved`);
      ctx.activeWork.delete(spec.id);
      worktree.remove(repoDir, wt.path);
      backlog.updateSpec(spec.file, { status: 'blocked' });
      entry.push(`- outcome: BLOCKED (agent decision) — ${String(result.blocker && result.blocker.decision_needed || '').slice(0, 200)}`);
      ctx.consecutiveFailures = 0;
      outcome = { id: spec.id, status: 'blocked', blocker: result.blocker, summary: result.summary, costUsd: itemCost };
      break;
    }

    // Rate limit: preserve work, sleep long, retry WITHOUT consuming the attempt.
    if (session.rateLimited) {
      worktree.commitWip(wt.path, `wip(${spec.id}): rate-limited — work preserved`);
      ctx.activeWork.delete(spec.id);
      worktree.remove(repoDir, wt.path);
      attempts -= 1;
      backlog.updateSpec(spec.file, { attempts });
      entry.push(`- rate limit hit — sleeping ${cfg.rate_limit_sleep_minutes} min, attempt not consumed`);
      console.log(`[rate-limit] ${spec.id}: sleeping ${cfg.rate_limit_sleep_minutes} min before retry.`);
      await sleep(cfg.rate_limit_sleep_minutes * 60000);
      continue;
    }

    // Hard failure: timeout / stall (no result file) / hollow completion / error.
    worktree.commitWip(wt.path, `wip(${spec.id}): attempt ${attempts} ${session.timedOut ? 'timed out' : 'stalled'} — work preserved for resume`);
    ctx.activeWork.delete(spec.id);
    worktree.remove(repoDir, wt.path);
    ctx.consecutiveFailures += 1;

    if (attempts < cfg.max_attempts) {
      entry.push(`- hard failure ${attempts}/${cfg.max_attempts} — retrying (resume from branch)`);
      continue;
    }
    const diagnosis = session.timedOut
      ? `Timed out ${attempts}x at ${cfg.per_item_timeout_minutes} min. Split the item, raise the budget, or investigate branch ${worktree.branchFor(spec.id)} (WIP preserved).`
      : `Session ended without a valid result file ${attempts}x (last exit ${session.exitCode}). WIP preserved on branch ${worktree.branchFor(spec.id)}. Last output: ${String(session.resultText).slice(0, 300)}`;
    backlog.updateSpec(spec.file, { status: 'blocked' });
    entry.push(`- outcome: BLOCKED after ${attempts} attempts — ${diagnosis.slice(0, 200)}`);
    outcome = { id: spec.id, status: 'blocked', blocker: { decision_needed: diagnosis, options: [], recommendation: null }, costUsd: itemCost };
  }

  // Atomic flush: one synchronous splice, no await in between, so no other
  // item can interleave. Ownership moves from openEntries to the journal.
  ctx.openEntries.delete(spec.id);
  ctx.journal.push(...entry);
  return outcome;
}

// ---------- main ----------

async function main() {
  const repoDir = u.projectDir();
  if (!u.isGitRepo(repoDir)) { console.error('Not a git repository.'); process.exit(1); }

  const cfg = loadRunnerConfig(repoDir);
  cfg.max_items = parseInt(arg('--max-items', cfg.max_items), 10);
  cfg.concurrency = parseInt(arg('--concurrency', cfg.concurrency), 10);
  if (arg('--budget', null) != null) cfg.run_budget_usd = Number(arg('--budget', null));
  const baseBranch = resolveBaseBranch(repoDir, cfg);
  if (baseBranch === u.defaultBranch(repoDir)) {
    console.error(`base_branch resolves to the default branch (${baseBranch}) — the runner builds on an integration branch only. Set runner.json base_branch (default "dev").`);
    process.exit(2);
  }
  if (!DRY_RUN && !u.run(`git rev-parse --verify --quiet refs/heads/${baseBranch}`, { cwd: repoDir }).ok) {
    console.error(`integration branch ${baseBranch} does not exist — launch through /sprint (the sprint runner creates it).`);
    process.exit(2);
  }

  // Pid + spend files: the sprint runner tracks THIS process by pid (never by
  // process name, which would see other repos' runners) and folds the batch's
  // spend into the sprint budget when it exits.
  const pidFile = path.join(u.runsDir(repoDir), '.builder.pid');
  const resultFile = path.join(u.runsDir(repoDir), '.builder-result.json');
  const writeBuilderResult = (spentUsd) => { try { u.writeJson(resultFile, { spentUsd, endedAt: u.dateTimeString() }); } catch { /* best effort */ } };
  if (!DRY_RUN) {
    u.writeFile(pidFile, String(process.pid));
    process.on('exit', () => {
      try { if (u.readFile(pidFile) === String(process.pid)) fs.unlinkSync(pidFile); } catch { /* gone */ }
    });
  }

  if (CLEAN_ORPHANS) {
    for (const orphan of worktree.listOrphans(repoDir, cfg.worktree_root)) {
      console.log('removing orphan worktree: ' + orphan);
      worktree.remove(repoDir, orphan);
    }
  }

  if (!DRY_RUN) reconcileCrashResidue(repoDir, cfg);

  // Anything still on disk after reconciliation is unknown residue — refuse.
  const orphans = worktree.listOrphans(repoDir, cfg.worktree_root);
  if (orphans.length && !DRY_RUN) {
    console.error(`Unknown worktree residue: ${orphans.join(', ')}\nInspect, then re-run with --clean-orphans.`);
    process.exit(1);
  }

  const all = backlog.loadAll(repoDir);
  // `.length`, not truthiness: ONLY_IDS is [] when --only is absent, and an empty array is truthy,
  // so an empty Set here would make every item fail `only.has(id)` and select nothing at all.
  const only = ONLY_IDS.length ? new Set(ONLY_IDS.map(backlog.normId)) : null;
  if (only) {
    const unknownIds = [...only].filter((id) => !all.some((s) => s.id === id));
    if (unknownIds.length) { console.error(`--only names unknown item(s): ${unknownIds.join(', ')}`); process.exit(2); }
  }
  const eligible = backlog.selectForRun(all, cfg.max_items, only);
  const stranded = backlog.diagnoseStranded(all, new Set(eligible.map((s) => s.id)));

  console.log(`backlog: ${all.length} items, ${eligible.length} selected (max ${cfg.max_items}, concurrency ${cfg.concurrency}, base ${baseBranch})`);
  console.log(`model: ${cfg.model}/${cfg.effort} (per-item model_tier overrides apply)${cfg.run_budget_usd ? ` | run budget: $${cfg.run_budget_usd}` : ' | run budget: none'}`);
  for (const s of eligible) console.log(`  -> ${s.id} [p${s.priority}] ${s.title}`);
  if (stranded.length) {
    console.log('STRANDED (ready but cannot run — fix these, they will not run themselves):');
    for (const s of stranded) console.log(`  !! ${s.id} ${s.title}\n     ${s.reasons.join('\n     ')}`);
  }

  if (!eligible.length) {
    console.log('Nothing runnable.');
    if (!DRY_RUN) backlog.regenIndex(repoDir);
    return;
  }

  if (DRY_RUN) {
    const profile = loadProfile({ dir: repoDir });
    const manifest = loadManifest(repoDir);
    const tier = rigor(repoDir);
    const first = eligible[0];
    const sessionCfg = resolveModelTier(first.model_tier, cfg);
    console.log(`\n--- DRY RUN: prompt for ${first.id} (model ${sessionCfg.model}/${sessionCfg.effort}) ---\n`);
    console.log(buildPrompt({ spec: first, profile, manifest, tier, cfg, branch: worktree.branchFor(first.id), resumed: worktree.branchExists(repoDir, worktree.branchFor(first.id)), graphBlock: graph.promptBlock(repoDir) }));
    return;
  }

  const profile = loadProfile({ dir: repoDir, refresh: true });
  const manifest = loadManifest(repoDir);
  const tier = rigor(repoDir);
  const journal = [
    `# Run ${u.dateTimeString()}`,
    `base: ${baseBranch} | tier: ${tier} | model: ${cfg.model}/${cfg.effort} | budget: ${cfg.run_budget_usd ? '$' + cfg.run_budget_usd : 'none'} | items: ${eligible.map((s) => s.id).join(', ')}`,
  ];
  if (stranded.length) {
    journal.push(`\n## Stranded (need human attention — did NOT run)`);
    for (const s of stranded) journal.push(`- ${s.id} ${s.title}: ${s.reasons.join('; ')}`);
  }

  const byId = Object.fromEntries(all.map((s) => [s.id, s]));
  const ctx = {
    repoDir, cfg, profile, manifest, tier, baseBranch, journal,
    graphBlock: graph.promptBlock(repoDir),  // the main checkout's graph; worktrees have none (gitignored)
    spentUsd: 0,
    consecutiveFailures: 0,
    succeeded: new Set(),          // ids that reached needs-review THIS run
    activeWork: new Map(),         // id -> {wtPath, specFile} for signal cleanup
    openEntries: new Map(),        // id -> per-item journal buffer, flushed atomically at item end
  };

  // ---- graceful shutdown: kill children, preserve WIP, release items ----
  let shuttingDown = false;
  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`\n[runner] ${sig} received — killing sessions, preserving work, releasing items…`);
    headless.killAll('SIGKILL');
    for (const [id, work] of ctx.activeWork) {
      try {
        worktree.commitWip(work.wtPath, `wip(${id}): interrupted by ${sig} — work preserved for resume`);
        worktree.remove(repoDir, work.wtPath);
        backlog.updateSpec(work.specFile, { status: 'ready' });
        console.error(`[runner] ${id}: WIP preserved, released to ready.`);
      } catch (e) { console.error(`[runner] ${id}: cleanup failed — ${e.message}`); }
    }
    // Flush the buffers of items still in flight so their (partial) trail
    // lands under its OWN heading, not lost or misattributed.
    for (const [id, entry] of ctx.openEntries) {
      journal.push(...entry, `- interrupted by ${sig} before completion — WIP preserved, released to ready`);
      ctx.openEntries.delete(id);
    }
    writeBuilderResult(ctx.spentUsd);
    try {
      u.appendFile(path.join(u.runsDir(repoDir), `${u.dateString()}-run.md`),
        journal.join('\n') + `\n\n## Interrupted by ${sig} at ${u.dateTimeString()} — spent $${ctx.spentUsd.toFixed(2)}\n`);
      backlog.regenIndex(repoDir);
    } catch { /* best effort */ }
    process.exit(130);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Under the sprint runner (--deps-integrated) a dependent starts only once its
  // dependencies are `done` — merged into the base branch it is cut from — read
  // fresh from disk, because the runner integrates while this batch runs.
  // Starting on a merely finished (needs-review) dependency means merging its
  // branch into the dependent, which conflicts with whatever else landed in base
  // meanwhile (live POC: item 5 blocked on harness/2 vs item 3's merged change).
  const liveStatus = () => Object.fromEntries(backlog.loadAll(repoDir).map((s) => [s.id, s.status]));
  const budgetOut = () => cfg.run_budget_usd && ctx.spentUsd >= cfg.run_budget_usd;
  const results = await pool(
    eligible,
    Math.max(1, cfg.concurrency),
    (spec) => executeItem(spec, ctx),
    (spec) => {
      if (budgetOut()) return false;
      if (DEPS_INTEGRATED) {
        const st = liveStatus();
        return spec.depends_on.every((d) => st[d] === 'done');
      }
      return spec.depends_on.every((d) =>
        ctx.succeeded.has(d) || (byId[d] && ['done', 'needs-review'].includes(byId[d].status)));
    },
    {
      pollMs: 15000,
      // Worth waiting for: a dependency still building in this batch, or finished
      // and about to be integrated by the runner. Anything else will not resolve here.
      isWaiting: DEPS_INTEGRATED ? (spec, { pendingIds, inFlightIds }) => {
        if (budgetOut()) return false;
        const st = liveStatus();
        return spec.depends_on.every((d) => st[d] === 'done'
          || pendingIds.has(d) || inFlightIds.has(d)
          || ['in-progress', 'needs-review'].includes(st[d]));
      } : null,
    }
  );

  // ---- write journal + decisions ----
  const stamp = u.dateString();
  const outcomes = results.map((r) => r.result).filter(Boolean);
  const done = outcomes.filter((o) => o.status === 'needs-review');
  const blocked = outcomes.filter((o) => o.status === 'blocked');
  const deferred = outcomes.filter((o) => o.status === 'deferred');
  const skipped = results.filter((r) => r.result && r.result.skipped).map((r) => r.item);

  if (skipped.length) {
    const budgetOut = cfg.run_budget_usd && ctx.spentUsd >= cfg.run_budget_usd;
    journal.push(`\n## Not started`);
    for (const s of skipped) journal.push(`- ${s.id} ${s.title}: ${budgetOut ? 'run budget reached' : 'dependency did not complete this run'}`);
  }
  journal.push(`\n## Summary\n- needs-review: ${done.length}\n- blocked: ${blocked.length}\n- deferred/not started: ${deferred.length + skipped.length}\n- spent: $${ctx.spentUsd.toFixed(2)}${cfg.run_budget_usd ? ` of $${cfg.run_budget_usd}` : ''}`);
  u.appendFile(path.join(u.runsDir(repoDir), `${stamp}-run.md`), journal.join('\n') + '\n');
  writeBuilderResult(ctx.spentUsd);

  const decisionsFile = appendDecisions(repoDir, blocked.map((b) => ({ ...b, title: (byId[b.id] || {}).title })));

  backlog.regenIndex(repoDir);
  console.log(`\nrun complete: ${done.length} needs-review, ${blocked.length} blocked, ${deferred.length + skipped.length} deferred/not-started, $${ctx.spentUsd.toFixed(2)} spent.`);
  console.log(`journal: .claude/backlog/runs/${stamp}-run.md${decisionsFile ? ` | decisions: ${path.relative(repoDir, decisionsFile)}` : ''}`);
}

if (require.main === module) {
  main().catch((e) => { console.error('[runner] fatal: ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = { executeItem, resolveModelTier, buildPrompt, reconcileCrashResidue };
