#!/usr/bin/env node
/**
 * Unattended backlog runner — executes ready backlog items in isolated git
 * worktrees via headless Claude Code sessions. One PR per completed item.
 * Never touches the default branch, never lowers a gate, never waits on a
 * human: blockers are written to runs/<date>-DECISIONS.md and the run moves on.
 *
 * Usage:
 *   node run-backlog.js [--max-items N] [--concurrency K] [--dry-run] [--clean-orphans]
 *
 * First runs MUST be supervised: use --dry-run, then watch a single-item run,
 * before any scheduled overnight execution.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../lib/utils');
const { loadProfile, summarize } = require('../lib/detect');
const { loadManifest, rigor, loadRunnerConfig } = require('../lib/manifest');
const backlog = require('./lib/backlog');
const worktree = require('./lib/worktree');
const headless = require('./lib/headless');
const { pool } = require('./lib/pool');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const DRY_RUN = process.argv.includes('--dry-run');
const CLEAN_ORPHANS = process.argv.includes('--clean-orphans');

// ---------- prompt ----------

function buildPrompt({ spec, profile, manifest, tier, cfg, branch }) {
  const gates = [];
  const c = profile.commands || {};
  if (c.typecheck) gates.push(`typecheck: ${c.typecheck}`);
  if (c.lint) gates.push(`lint: ${c.lint}`);
  if (c.test) gates.push(`tests: ${c.test}`);
  if (c.build) gates.push(`build: ${c.build}`);
  if (tier === 'full' && c.e2e) gates.push(`e2e (touched flows only): ${c.e2e}`);

  return `You are an autonomous engineer executing ONE backlog item in an UNATTENDED run. No human is available — never wait for input.

## Working rules (non-negotiable)
- You are in an isolated git worktree on branch ${branch}. Work ONLY here. Never checkout, merge, or push any other branch. Never push to the default branch.
- No deploys, no destructive operations, no dependency major-version upgrades unless the spec explicitly says so. Never touch secrets or production config.
- If you hit a decision you are not authorized to make, or a gate you cannot pass after honest attempts: STOP working the item and report it as blocked (see Completion). Do NOT lower or skip gates to force a pass.

## Project context
${manifest.exists ? `Architecture manifest (.claude/ARCHITECTURE.md):\n${manifest.body.slice(0, 3000)}` : 'No architecture manifest.'}
Rigor tier: ${tier}
Detected profile:
${summarize(profile)}

## The backlog item
${spec.body}

## Definition of done (ALL required)
1. Every checkbox under "Acceptance criteria" demonstrably satisfied — check each one off in your head and list the evidence.
2. Regression guard respected: nothing listed there breaks.
3. Gates green:
${gates.map((g) => `   - ${g}`).join('\n') || '   - (no toolchain gates detected — at minimum, exercise the change manually and describe the evidence)'}
4. Self-review done: re-read your full diff for correctness bugs, security issues (secrets, injection, authz), and debug artifacts. Fix what you find, re-run gates.
5. Work committed on ${branch} in small conventional commits.
${cfg.create_pr ? `6. Open a PR: \`gh pr create\` with a summary, test evidence, and reference to backlog item ${spec.id}. If gh or a remote is unavailable, skip the PR and note it.` : ''}

## Completion (MANDATORY last step)
Write the file .claude-harness-result.json (in the worktree root, valid JSON, nothing else in it):
- Completed: {"status":"completed","summary":"<what shipped + evidence per acceptance criterion>","pr_url":"<url or null>","gates":{"test":"pass","lint":"pass",...}}
- Blocked:   {"status":"blocked","summary":"<what you tried>","blocker":{"decision_needed":"<the specific question for the human>","options":["<option A + trade-off>","<option B + trade-off>"],"recommendation":"<your pick and why>"}}
This file is how the runner reads your outcome — without it the item is treated as failed.`;
}

// ---------- per-item execution ----------

async function executeItem(spec, ctx) {
  const { repoDir, cfg, profile, manifest, tier, baseBranch, journal } = ctx;
  const startedAt = Date.now();
  journal.push(`\n### ${spec.id} — ${spec.title}\n- started: ${u.dateTimeString()}`);

  backlog.updateSpec(spec.file, { status: 'in-progress', attempts: spec.attempts + 1 });

  const wt = worktree.create(repoDir, spec.id, baseBranch, cfg.worktree_root);
  if (!wt.ok) {
    backlog.updateSpec(spec.file, { status: 'blocked' });
    journal.push(`- FAILED to create worktree: ${wt.error}`);
    return { id: spec.id, status: 'blocked', blocker: { decision_needed: `Worktree creation failed: ${wt.error}` } };
  }

  const prompt = buildPrompt({ spec, profile, manifest, tier, cfg, branch: wt.branch });
  const session = await headless.runSession({
    claudeBin: cfg.claude_bin,
    prompt,
    cwd: wt.path,
    timeoutMs: cfg.per_item_timeout_minutes * 60000,
    maxTurns: cfg.per_item_max_turns,
    allowedTools: cfg.allowed_tools,
  });

  const result = headless.readResultFile(wt.path);
  const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);
  journal.push(`- session: ${session.timedOut ? 'TIMED OUT' : `exit ${session.exitCode}`}, ${session.numTurns} turns, $${session.costUsd.toFixed(2)}, ${minutes}min`);

  let outcome;
  if (result && result.status === 'completed') {
    backlog.updateSpec(spec.file, { status: 'needs-review', pr_url: result.pr_url || undefined });
    journal.push(`- outcome: needs-review${result.pr_url ? ` — ${result.pr_url}` : ''}`);
    journal.push(`- summary: ${String(result.summary || '').slice(0, 500)}`);
    outcome = { id: spec.id, status: 'needs-review', pr_url: result.pr_url };
  } else {
    const blocker = (result && result.blocker) || {
      decision_needed: session.timedOut
        ? `Item timed out after ${cfg.per_item_timeout_minutes} minutes. Split it, raise the budget, or investigate.`
        : `Session ended without a result file (exit ${session.exitCode}). Investigate the branch ${wt.branch}. Last output: ${String(session.resultText).slice(0, 400)}`,
      options: [],
      recommendation: null,
    };
    backlog.updateSpec(spec.file, { status: 'blocked' });
    journal.push(`- outcome: BLOCKED — ${blocker.decision_needed.slice(0, 200)}`);
    outcome = { id: spec.id, status: 'blocked', blocker, summary: result && result.summary };
  }

  worktree.remove(repoDir, wt.path); // branch (and PR) survive
  return outcome;
}

// ---------- main ----------

async function main() {
  const repoDir = u.projectDir();
  if (!u.isGitRepo(repoDir)) { console.error('Not a git repository.'); process.exit(1); }

  const cfg = loadRunnerConfig(repoDir);
  cfg.max_items = parseInt(arg('--max-items', cfg.max_items), 10);
  cfg.concurrency = parseInt(arg('--concurrency', cfg.concurrency), 10);
  const baseBranch = cfg.base_branch === 'auto' ? u.defaultBranch(repoDir) : cfg.base_branch;

  if (CLEAN_ORPHANS) {
    for (const orphan of worktree.listOrphans(repoDir, cfg.worktree_root)) {
      console.log('removing orphan worktree: ' + orphan);
      worktree.remove(repoDir, orphan);
    }
  }

  const orphans = worktree.listOrphans(repoDir, cfg.worktree_root);
  if (orphans.length && !DRY_RUN) {
    console.error(`Orphan worktrees exist (crashed run?): ${orphans.join(', ')}\nInspect them, then re-run with --clean-orphans.`);
    process.exit(1);
  }

  const all = backlog.loadAll(repoDir);
  const eligible = backlog.topoSort(backlog.runnable(all)).slice(0, cfg.max_items);

  console.log(`backlog: ${all.length} items, ${eligible.length} selected (max ${cfg.max_items}, concurrency ${cfg.concurrency}, base ${baseBranch})`);
  for (const s of eligible) console.log(`  -> ${s.id} [p${s.priority}] ${s.title}`);

  if (!eligible.length) { console.log('Nothing runnable. (Items must be status:ready, DoR-valid, deps satisfied.)'); backlog.regenIndex(repoDir); return; }

  if (DRY_RUN) {
    const profile = loadProfile({ dir: repoDir });
    const manifest = loadManifest(repoDir);
    const tier = rigor(repoDir);
    console.log('\n--- DRY RUN: prompt for first item ---\n');
    console.log(buildPrompt({ spec: eligible[0], profile, manifest, tier, cfg, branch: `harness/${eligible[0].id}` }));
    return;
  }

  const profile = loadProfile({ dir: repoDir, refresh: true });
  const manifest = loadManifest(repoDir);
  const tier = rigor(repoDir);
  const journal = [`# Run ${u.dateTimeString()}`, `base: ${baseBranch} | tier: ${tier} | items: ${eligible.map((s) => s.id).join(', ')}`];
  const ctx = { repoDir, cfg, profile, manifest, tier, baseBranch, journal };

  const byId = Object.fromEntries(all.map((s) => [s.id, s]));
  const results = await pool(
    eligible,
    Math.max(1, cfg.concurrency),
    (spec) => executeItem(spec, ctx),
    (spec, doneIds) => spec.depends_on.every((d) => doneIds.has(d) || !eligible.some((e) => e.id === d) && byId[d] && ['done', 'needs-review'].includes(byId[d].status))
  );

  // ---- write journal + decisions ----
  const stamp = u.dateString();
  const outcomes = results.map((r) => r.result).filter(Boolean);
  const done = outcomes.filter((o) => o.status === 'needs-review');
  const blocked = outcomes.filter((o) => o.status === 'blocked');

  journal.push(`\n## Summary\n- needs-review: ${done.length}\n- blocked: ${blocked.length}`);
  u.appendFile(path.join(u.runsDir(repoDir), `${stamp}-run.md`), journal.join('\n') + '\n');

  if (blocked.length) {
    const lines = [`# Decisions needed — run ${u.dateTimeString()}`, '', 'Answer each, append the answer to the item spec, flip the item back to `ready`. `/sprint-review` walks through this file.', ''];
    for (const b of blocked) {
      lines.push(`## ${b.id}`);
      if (b.summary) lines.push(`What was tried: ${b.summary}`);
      lines.push(`**Decision needed:** ${b.blocker.decision_needed}`);
      for (const opt of b.blocker.options || []) lines.push(`- option: ${opt}`);
      if (b.blocker.recommendation) lines.push(`**Agent recommendation:** ${b.blocker.recommendation}`);
      lines.push('');
    }
    u.appendFile(path.join(u.runsDir(repoDir), `${stamp}-DECISIONS.md`), lines.join('\n') + '\n');
  }

  backlog.regenIndex(repoDir);
  console.log(`\nrun complete: ${done.length} needs-review, ${blocked.length} blocked.`);
  console.log(`journal: .claude/backlog/runs/${stamp}-run.md${blocked.length ? ` | decisions: .claude/backlog/runs/${stamp}-DECISIONS.md` : ''}`);
}

main().catch((e) => { console.error('[runner] fatal: ' + (e && e.stack || e)); process.exit(1); });
