#!/usr/bin/env node
/**
 * THE sprint runner — one automated, independent process that takes a scope
 * and a parallelism and drives the backlog to `done` with no human in the loop.
 *
 * There is no attended/unattended split any more. The owner gives two things:
 *   - the SCOPE (item ids; omitted = every ready item), and
 *   - the PARALLELISM (concurrent build sessions).
 * Everything else is the runner's call, under .claude/harness/decision-doctrine.md:
 *
 *   0. RATIFY   — scoped `draft` items that pass the Definition of Ready are
 *                 flipped to `ready` (the owner scoping them is the mandate).
 *   1. BUILD    — run-backlog.js (the builder) runs ready items in isolated
 *                 worktrees, K at a time. It exits at max_items; the runner
 *                 respawns it while work remains, so parallelism is continuous.
 *   2. DECIDE   — every `blocked` item gets an autonomous ruling (recorded to the
 *                 spec and the journal) and returns to `ready`, unless it falls in
 *                 a reserved category (doctrine §3) — then it is parked, once.
 *   3. INTEGRATE— every `needs-review` item is merged --no-ff into the
 *                 integration branch (default `dev`), dependencies synced, gates
 *                 run on the MERGED tree, and only then marked `done` and pushed.
 *                 Red gates or an irreconcilable conflict roll base back.
 *   4. REPORT   — when nothing in scope can move, write runs/<date>-sprint.md
 *                 (shipped, decided on the owner's behalf, parked, stranded) and
 *                 exit 0.
 *
 * Self-healing: run under sprint.sh (keepalive restarts a dead runner), the
 * builder is respawned if it dies, an interrupted merge is rolled back on
 * restart unless already pushed, rate limits back off, and both a poisoned
 * item and an endlessly re-blocked item degrade to "parked for the owner"
 * rather than an infinite token burn. A sprint-level budget caps total spend.
 *
 * Hard rules: never touches the default branch, never lowers a gate, never
 * throws work away, never force-pushes.
 *
 * Usage:
 *   sprint.sh [--only IDS] [--concurrency K]           (detached, via /sprint)
 *   node supervise.js [--only IDS] [--concurrency K] [--max-items N] [--budget USD]
 *                     [--poll S] [--once] [--quiet] [--dry-run]
 *   node supervise.js --status | --stop
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

const u = require('../lib/utils');
const { loadRunnerConfig, resolveBaseBranch } = require('../lib/manifest');
const backlog = require('./lib/backlog');
const headless = require('./lib/headless');
const integrate = require('./lib/integrate');
const decide = require('./lib/decide');
const graph = require('../lib/graph');

const REPO = path.resolve(__dirname, '../../..');

/** Exit codes. sprint.sh restarts on anything except DRAINED and FATAL. */
const EXIT = { DRAINED: 0, FATAL: 3, RELOAD: 75 };

/** A runner session (decide/resolve/repair) is bounded far tighter than a build session. */
const SESSION_TURNS = 60;
const SESSION_TIMEOUT_MIN = 30;
/** Give up on an item after this many failed integration attempts — poison-pill guard. */
const MAX_INTEGRATION_FAILURES = 2;
/** Autonomous decisions allowed per item before it is parked for the owner. */
const MAX_DECISIONS = 2;

const files = (repoDir = REPO) => {
  const runs = u.runsDir(repoDir);
  return {
    state: path.join(runs, '.supervisor-state.json'),
    pid: path.join(runs, '.supervisor.pid'),
    keepalive: path.join(runs, '.keepalive.pid'),
    builderPid: path.join(runs, '.builder.pid'),
    builderResult: path.join(runs, '.builder-result.json'),
  };
};

// ---------- args ----------

const FLAGS = ['--only', '--concurrency', '--max-items', '--budget', '--poll', '--once', '--quiet', '--dry-run', '--status', '--stop', '--help', '-h'];
const VALUE_FLAGS = ['--only', '--concurrency', '--max-items', '--budget', '--poll'];
const USAGE = `Usage: node supervise.js [--only IDS] [--concurrency K] [--max-items N] [--budget USD]
                         [--poll S] [--once] [--quiet] [--dry-run]
       node supervise.js --status | --stop

  --only IDS       sprint scope: comma-separated item ids (default: every ready item)
  --concurrency K  parallel build sessions (default: runner.json concurrency)
  --max-items N    items per builder batch (default: runner.json max_items)
  --budget USD     sprint spend ceiling (default: runner.json sprint_budget_usd)
  --dry-run        show scope, ratifications and the first prompt; spend nothing
  --status         print the live sprint's state
  --stop           stop the sprint (keepalive, runner, builder — WIP preserved)

Launch detached through .claude/harness/runner/sprint.sh (what /sprint does).`;

function parseArgs(argv) {
  const unknown = argv.filter((a, i) => (a.startsWith('-') ? !FLAGS.includes(a) : !VALUE_FLAGS.includes(argv[i - 1])));
  const val = (f) => { const i = argv.indexOf(f); return i === -1 ? null : argv[i + 1]; };
  return {
    unknown,
    help: argv.includes('--help') || argv.includes('-h'),
    only: (val('--only') || '').split(',').map((s) => s.trim()).filter(Boolean).map(backlog.normId),
    concurrency: val('--concurrency') ? parseInt(val('--concurrency'), 10) : null,
    maxItems: val('--max-items') ? parseInt(val('--max-items'), 10) : null,
    budget: val('--budget') != null ? Number(val('--budget')) : null,
    poll: Number(val('--poll') || 60),
    once: argv.includes('--once'),
    quiet: argv.includes('--quiet'),
    dryRun: argv.includes('--dry-run'),
    status: argv.includes('--status'),
    stop: argv.includes('--stop'),
  };
}

let QUIET = false;
function log(msg) {
  if (QUIET) return;
  process.stdout.write(`${u.dateTimeString()} ${msg}\n`);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------- persistent state (survives a runner restart) ----------

function loadState(repoDir = REPO) {
  const state = u.readJson(files(repoDir).state) || {};
  // Field-by-field defaults so a state file from an older runner resumes
  // instead of crashing the cycle on undefined.
  return {
    sprintId: state.sprintId || null,
    escalated: state.escalated || [],
    integrationFailures: state.integrationFailures || {},
    decisions: state.decisions || {},
    // The crash-recovery record — dropping it would silently disable
    // recoverInFlight on exactly the restart that needs it.
    inFlight: state.inFlight || null,
    shipped: state.shipped || [],
    spentUsd: state.spentUsd || 0,
    builderSpawns: state.builderSpawns || 0,
    cycles: state.cycles || 0,
    startedAt: state.startedAt || u.dateTimeString(),
  };
}
function saveState(state, repoDir = REPO) { u.writeJson(files(repoDir).state, state); }

/**
 * A new sprint starts with fresh counters; a keepalive restart of the same
 * sprint (same HARNESS_SPRINT_ID) resumes them. inFlight is never reset here —
 * recoverInFlight consumes it first.
 */
function beginSprint(state, sprintId) {
  if (state.sprintId === sprintId) return state;
  return {
    ...state,
    sprintId,
    escalated: [], integrationFailures: {}, decisions: {}, shipped: [],
    spentUsd: 0, builderSpawns: 0, cycles: 0, startedAt: u.dateTimeString(),
  };
}

function baseSha(repoDir = REPO) {
  const r = u.run('git rev-parse HEAD', { cwd: repoDir });
  return r.ok ? r.output.trim() : null;
}

function hasOrigin(repoDir = REPO) { return u.run('git remote get-url origin', { cwd: repoDir }).ok; }

/**
 * Undo a merge that landed but never finished being verified.
 *
 * integrateItem is transactional against its own failures, but not against the
 * process dying between `git merge` and the gates going green. That leaves an
 * UNGATED merge on base, which the next cycle would read as already integrated
 * and mark done without a gate. Rolling back is safe only while the merge is
 * unpublished — push is the last step of a successful integration.
 */
function recoverInFlight(state, cfg, repoDir = REPO) {
  const inFlight = state.inFlight;
  if (!inFlight) return;
  delete state.inFlight;

  const head = baseSha(repoDir);
  if (!head || head === inFlight.baseHead) { saveState(state, repoDir); return; }

  const onRemote = u.run(`git branch -r --contains ${head} --list origin/${cfg.base_branch}`, { cwd: repoDir });
  if (onRemote.ok && onRemote.output.trim()) {
    log(`[recover] item ${inFlight.id}: merge is already on origin/${cfg.base_branch} — gated before push, leaving it.`);
    saveState(state, repoDir);
    return;
  }

  log(`[recover] item ${inFlight.id}: an ungated merge was interrupted — resetting ${cfg.base_branch} to ${inFlight.baseHead.slice(0, 8)}`);
  u.run('git merge --abort', { cwd: repoDir });
  u.run(`git reset --hard ${inFlight.baseHead}`, { cwd: repoDir });
  saveState(state, repoDir);
}

// ---------- the integration branch ----------

/**
 * Make sure the main checkout sits on the integration branch, creating it from
 * the default branch if this repo has never had one. Refuses a dirty tree
 * rather than carrying someone's uncommitted work into a merge.
 * @returns {{ok:true, created?:boolean} | {ok:false, error:string}}
 */
function ensureBaseBranch(cfg, repoDir = REPO, { dryRun = false } = {}) {
  const base = cfg.base_branch;
  const defaultBranch = u.defaultBranch(repoDir);
  if (!base || base === defaultBranch) {
    return { ok: false, error: `base_branch must be an integration branch, not the default branch (${defaultBranch}). Set runner.json base_branch (default "dev").` };
  }
  const origin = hasOrigin(repoDir);
  if (origin && !dryRun) u.run(`git fetch -q origin ${base}`, { cwd: repoDir, timeout: 120000 });

  let created = false;
  const local = u.run(`git rev-parse --verify --quiet refs/heads/${base}`, { cwd: repoDir }).ok;
  if (!local) {
    if (dryRun) return { ok: true, created: true };
    const remote = origin && u.run(`git rev-parse --verify --quiet refs/remotes/origin/${base}`, { cwd: repoDir }).ok;
    const from = remote ? `origin/${base}` : defaultBranch;
    const r = u.run(`git branch ${base} ${from}`, { cwd: repoDir });
    if (!r.ok) return { ok: false, error: `could not create ${base} from ${from}: ${r.output}` };
    created = true;
    log(`[base] created integration branch ${base} from ${from}`);
  }

  const current = u.run('git rev-parse --abbrev-ref HEAD', { cwd: repoDir });
  if (current.ok && current.output.trim() !== base) {
    if (dryRun) return { ok: true, created, switchFrom: current.output.trim() };
    const dirty = u.run('git status --porcelain --untracked-files=no', { cwd: repoDir });
    if (dirty.ok && dirty.output.trim()) {
      return { ok: false, error: `working tree has uncommitted changes on ${current.output.trim()} — commit or stash them, then relaunch (the runner merges into ${base} in this checkout).` };
    }
    const co = u.run(`git checkout -q ${base}`, { cwd: repoDir });
    if (!co.ok) return { ok: false, error: `could not check out ${base}: ${co.output}` };
    log(`[base] switched main checkout ${current.output.trim()} -> ${base}`);
  }
  if (origin && !dryRun) {
    const remoteExists = u.run(`git rev-parse --verify --quiet refs/remotes/origin/${base}`, { cwd: repoDir }).ok;
    if (remoteExists) u.run(`git merge -q --ff-only origin/${base}`, { cwd: repoDir });
    else u.run(`git push -q -u origin ${base}`, { cwd: repoDir, timeout: 180000 });
  }
  return { ok: true, created };
}

// ---------- process control ----------

function readPid(file) {
  const pid = parseInt(u.readFile(file) || '', 10);
  return Number.isFinite(pid) && pid > 0 ? pid : null;
}
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Builder liveness from ITS pid file — never a process-name match, which sees other repos' runners. */
function builderAlive(repoDir = REPO) { return pidAlive(readPid(files(repoDir).builderPid)); }

/**
 * Spawn a detached builder. Detached on purpose: if the runner is restarted by
 * its keepalive, an in-flight batch must not die with it.
 */
function spawnBuilder(opts, repoDir = REPO) {
  const logFile = path.join(u.runsDir(repoDir), `${u.dateString()}-builder.log`);
  u.ensureDir(path.dirname(logFile));
  const fd = fs.openSync(logFile, 'a');
  const args = [path.join(__dirname, 'run-backlog.js'), '--deps-integrated', '--concurrency', String(opts.concurrency), '--max-items', String(opts.maxItems)];
  if (opts.only && opts.only.length) args.push('--only', opts.only.join(','));
  if (opts.budget != null) args.push('--budget', String(Math.max(0, opts.budget)));
  const child = spawn(process.execPath, args, { cwd: repoDir, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  // Written here as well as by the builder itself, so the next cycle cannot
  // race the builder's own startup and spawn a second one.
  u.writeFile(files(repoDir).builderPid, String(child.pid));
  log(`[builder] spawned pid ${child.pid} -> ${path.relative(repoDir, logFile)}`);
  return child.pid;
}

/** Fold a finished builder's spend into the sprint total (once). */
function collectBuilderSpend(state, repoDir = REPO) {
  const f = files(repoDir).builderResult;
  const res = u.readJson(f);
  if (!res) return;
  state.spentUsd += Number(res.spentUsd) || 0;
  try { fs.unlinkSync(f); } catch { /* gone */ }
}

// ---------- the session adapter ----------

/**
 * Run one bounded headless session and return its parsed result file.
 * Fails CLOSED: any failure returns null, and every caller treats null as
 * "leave the item where it is and try again next cycle" — never as success.
 */
function makeSessionRunner(cfg, state) {
  return async function runSession({ prompt, cwd, label }) {
    try { fs.unlinkSync(path.join(cwd, headless.RESULT_FILE)); } catch { /* none */ }
    const session = await headless.runSession({
      claudeBin: cfg.claude_bin || 'claude',
      prompt,
      cwd,
      timeoutMs: SESSION_TIMEOUT_MIN * 60000,
      maxTurns: SESSION_TURNS,
      allowedTools: cfg.allowed_tools,
      model: cfg.decision_model || cfg.model,
      effort: cfg.decision_effort || cfg.effort,
      narrate: !QUIET,
      label,
      watchdogGraceMs: (cfg.watchdog_grace_seconds || 90) * 1000,
    });
    if (state) { state.spentUsd += session.costUsd || 0; saveState(state); }
    const result = headless.readResultFile(cwd);
    try { fs.unlinkSync(path.join(cwd, headless.RESULT_FILE)); } catch { /* none */ }
    if (session.rateLimited) {
      log(`[session] ${label}: rate limited — backing off ${cfg.rate_limit_sleep_minutes || 60}min`);
      await sleep((cfg.rate_limit_sleep_minutes || 60) * 60000);
    }
    return result;
  };
}

// ---------- ratification ----------

/** Scoped drafts that pass the Definition of Ready become `ready`. Returns the ids flipped. */
function ratifyScoped(specs, only, { apply = true } = {}) {
  if (!only || !only.size) return [];
  const flipped = [];
  for (const s of specs) {
    if (!only.has(s.id) || s.status !== 'draft') continue;
    if (!backlog.dorCheck({ ...s, status: 'ready' }).ok) continue;
    if (apply) backlog.updateSpec(s.file, { status: 'ready', attempts: 0 });
    flipped.push(s.id);
  }
  return flipped;
}

// ---------- one cycle ----------

async function cycle(ctx) {
  const { cfg, state, runSession, scope } = ctx;
  const inScope = (s) => !scope.only.size || scope.only.has(s.id);
  const all = backlog.loadAll(REPO);
  const specs = all.filter(inScope);
  const byStatus = (st) => specs.filter((x) => x.status === st);

  // --- 1. integrate everything finished ------------------------------
  // Serially, in dependency order: each merge changes the base the next one
  // is gated against.
  for (const spec of backlog.topoSort(byStatus('needs-review'))) {
    const failures = state.integrationFailures[spec.id] || 0;
    if (failures >= MAX_INTEGRATION_FAILURES) continue;

    state.inFlight = { id: spec.id, baseHead: baseSha() };
    saveState(state);
    const result = await integrate.integrateItem(REPO, spec, cfg, { runSession, log });
    delete state.inFlight;

    if (result.status === 'integrated') {
      // Never credit `done` to code that is not on the integration branch.
      const guard = backlog.closeGuard(spec, { repoDir: REPO, baseBranch: cfg.base_branch, sha: result.mergedAt });
      if (!guard.ok) {
        state.integrationFailures[spec.id] = failures + 1;
        backlog.updateSpec(spec.file, { status: 'blocked' });
        decide.journalDecision(REPO, {
          id: spec.id, title: spec.title, status: 'escalated',
          escalationReason: `close guard: ${guard.message}`,
          blocker: { decision_needed: guard.message },
        });
        log(`[integrate] ${spec.id}: BLOCKED by close guard — ${guard.message}`);
        saveState(state);
        continue;
      }
      backlog.updateSpec(spec.file, { status: 'done', ...(result.mergedAt ? { commit: result.mergedAt } : {}) });
      backlog.regenIndex(REPO);
      await integrate.commitBookkeeping(REPO, `chore(backlog): close item ${spec.id} — ${spec.title}\n\nActor: sprint runner (merged into ${cfg.base_branch} with gates green on the merged tree).`);
      const push = await integrate.pushBase(REPO, cfg);
      log(`[integrate] ${spec.id}: DONE${push.ok ? ' and pushed' : ` (not pushed: ${String(push.output).slice(0, 120)})`}`);
      delete state.integrationFailures[spec.id];
      if (!state.shipped.includes(spec.id)) state.shipped.push(spec.id);
      // Keep the codebase graph current for the next batch's prompts. Best
      // effort and never a gate: code-only, local, incremental.
      if (graph.loadConfig(REPO).refresh_after_merge && graph.available(REPO)) {
        const g = graph.build(REPO);
        log(`[graph] ${g.ok ? 'refreshed after merging ' + spec.id : 'refresh failed (ignored): ' + g.output.split('\n').pop()}`);
      }
    } else if (result.status === 'blocked') {
      state.integrationFailures[spec.id] = failures + 1;
      backlog.updateSpec(spec.file, { status: 'blocked' });
      decide.journalDecision(REPO, {
        id: spec.id, title: spec.title, status: 'escalated',
        escalationReason: `integration failed: ${result.reason}`,
        blocker: result.blocker || { decision_needed: result.reason },
      });
      log(`[integrate] ${spec.id}: BLOCKED — ${result.reason}`);
    } else {
      log(`[integrate] ${spec.id}: skipped — ${result.reason}`);
    }
    saveState(state);
  }

  // --- 2. unblock what can be unblocked ------------------------------
  for (const spec of byStatus('blocked')) {
    if (state.escalated.includes(spec.id)) continue;
    // A blocked item whose integration failed is a code problem, not a question.
    if ((state.integrationFailures[spec.id] || 0) >= MAX_INTEGRATION_FAILURES) {
      state.escalated.push(spec.id); saveState(state); continue;
    }
    // Runaway guard: decided -> ready -> blocked again must not loop forever.
    const decisions = state.decisions[spec.id] || 0;
    if (decisions >= MAX_DECISIONS) {
      log(`[decide] ${spec.id}: PARKED — already decided ${decisions}x and still blocked`);
      decide.journalDecision(REPO, {
        id: spec.id, title: spec.title, status: 'escalated',
        escalationReason: `autonomously decided ${decisions} times and it came back blocked each time — the decision is not the problem`,
        blocker: { decision_needed: `Item ${spec.id} keeps failing after autonomous decisions. Read its spec's Decision sections and the builder log.` },
      });
      state.escalated.push(spec.id);
      saveState(state);
      continue;
    }
    const result = await decide.decideBlocked(REPO, spec, cfg, { runSession, log });
    if (result.status === 'decided') {
      state.decisions[spec.id] = decisions + 1;
      backlog.updateSpec(spec.file, { status: 'ready', attempts: 0 });
      await integrate.commitBookkeeping(REPO, `chore(backlog): decide item ${spec.id} — ${spec.title}\n\nActor: sprint runner decide pass under .claude/harness/decision-doctrine.md. Ruling appended to the spec.`);
    } else {
      state.escalated.push(spec.id);
    }
    saveState(state);
  }

  // --- 3. keep building ----------------------------------------------
  const fresh = backlog.loadAll(REPO);
  const scoped = fresh.filter(inScope);
  const runnable = backlog.selectForRun(fresh, Number.MAX_SAFE_INTEGER, scope.only.size ? scope.only : null);
  const inProgress = scoped.filter((s) => s.status === 'in-progress');
  const needsReview = scoped.filter((s) => s.status === 'needs-review'
    && (state.integrationFailures[s.id] || 0) < MAX_INTEGRATION_FAILURES);
  const alive = builderAlive();
  if (!alive) collectBuilderSpend(state);

  const remaining = scope.budget != null ? scope.budget - state.spentUsd : null;
  const budgetOut = remaining != null && remaining <= 0;
  // in-progress with no live builder is crash residue: a builder's boot
  // reconciliation releases it, so spawn one for that too.
  if (!alive && !budgetOut && (runnable.length || inProgress.length)) {
    spawnBuilder({ ...scope, only: [...scope.only], budget: remaining });
    state.builderSpawns += 1;
  }

  // --- 4. done? -------------------------------------------------------
  const count = (st) => scoped.filter((s) => s.status === st).length;
  log(`[cycle ${state.cycles}] runnable=${runnable.length} in-progress=${inProgress.length} needs-review=${needsReview.length} blocked=${count('blocked')} done=${count('done')} spent=$${state.spentUsd.toFixed(2)}${scope.budget != null ? `/$${scope.budget}` : ''}`);
  const builderRunning = builderAlive();
  const finished = !builderRunning && !needsReview.length && !inProgress.length && (budgetOut || !runnable.length);
  return { finished, budgetOut };
}

// ---------- the close report ----------

function writeReport(ctx, { budgetOut }) {
  const { cfg, state, scope } = ctx;
  const all = backlog.loadAll(REPO);
  const scoped = all.filter((s) => !scope.only.size || scope.only.has(s.id));
  const stamp = u.dateString();
  const file = path.join(u.runsDir(REPO), `${stamp}-sprint.md`);
  const stranded = backlog.diagnoseStranded(scoped, new Set());
  const line = (s) => `- ${s.id} — ${s.title}`;
  const decided = Object.entries(state.decisions).map(([id, n]) => `- ${id}: ${n} autonomous ruling(s) — see the spec's "Decision" section`);
  const parked = scoped.filter((s) => s.status === 'blocked');
  const body = [
    `# Sprint ${state.sprintId || ''} — closed ${u.dateTimeString()}`,
    '',
    `scope: ${scope.only.size ? [...scope.only].join(', ') : 'all ready items'} | parallelism: ${scope.concurrency} | base: ${cfg.base_branch} | model: ${cfg.model}/${cfg.effort}`,
    `spent: $${state.spentUsd.toFixed(2)}${scope.budget != null ? ` of $${scope.budget}` : ''} | builder batches: ${state.builderSpawns} | cycles: ${state.cycles}${budgetOut ? ' | **stopped: sprint budget exhausted**' : ''}`,
    '',
    `## Shipped — merged into ${cfg.base_branch}, gates green, pushed (${state.shipped.length})`,
    ...(state.shipped.length ? state.shipped.map((id) => line(all.find((s) => s.id === id) || { id, title: '' })) : ['_none_']),
    '',
    `## Decided on the owner's behalf (${decided.length})`,
    ...(decided.length ? decided : ['_none_']),
    '',
    `## Parked — needs the owner (${parked.length})`,
    ...(parked.length ? parked.map(line) : ['_none_']),
    parked.length ? `\nQuestions, options and recommendations: \`runs/*-DECISIONS.md\`. Answer with /sprint-review.` : '',
    '',
    `## Stranded — in scope but could not run (${stranded.length})`,
    ...(stranded.length ? stranded.map((s) => `- ${s.id} — ${s.title}: ${s.reasons.join('; ')}`) : ['_none_']),
    '',
    `Build journals: \`runs/${stamp}-run.md\` · builder log: \`runs/${stamp}-builder.log\``,
    '',
  ].join('\n');
  u.appendFile(file, body);
  return file;
}

// ---------- control verbs ----------

function status() {
  const f = files();
  const state = loadState();
  console.log(`keepalive: ${pidAlive(readPid(f.keepalive)) ? `running (pid ${readPid(f.keepalive)})` : 'not running'}`);
  console.log(`runner:    ${pidAlive(readPid(f.pid)) ? `running (pid ${readPid(f.pid)})` : 'not running'}`);
  console.log(`builder:   ${builderAlive() ? `running (pid ${readPid(f.builderPid)})` : 'not running'}`);
  console.log(`sprint:    ${state.sprintId || '—'} since ${state.startedAt} | cycles ${state.cycles} | spent $${state.spentUsd.toFixed(2)}`);
  console.log(`shipped:   ${state.shipped.join(', ') || '—'}`);
  console.log(`parked:    ${state.escalated.join(', ') || '—'}`);
  const counts = {};
  for (const s of backlog.loadAll(REPO)) counts[s.status] = (counts[s.status] || 0) + 1;
  console.log(`backlog:   ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ') || 'empty'}`);
}

function stop() {
  const f = files();
  // Order matters: the keepalive first, or it restarts what we stop.
  const steps = [['keepalive', f.keepalive, 'SIGTERM'], ['runner', f.pid, 'SIGINT'], ['builder', f.builderPid, 'SIGTERM']];
  for (const [name, file, sig] of steps) {
    const pid = readPid(file);
    if (!pidAlive(pid)) { console.log(`${name}: not running`); continue; }
    try { process.kill(pid, sig); console.log(`${name}: ${sig} -> pid ${pid}`); } catch (e) { console.log(`${name}: ${e.message}`); }
  }
  console.log('Builder sessions are killed with WIP committed to harness/<id> and items released to ready; an unpushed merge in flight is rolled back on the next launch.');
}

// ---------- main ----------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return EXIT.DRAINED; }
  if (opts.unknown.length) { console.error(`Unknown argument(s): ${opts.unknown.join(', ')}\n\n${USAGE}`); return EXIT.FATAL; }
  if (opts.status) { status(); return EXIT.DRAINED; }
  if (opts.stop) { stop(); return EXIT.DRAINED; }
  QUIET = opts.quiet;

  if (!u.isGitRepo(REPO)) { console.error('Not a git repository.'); return EXIT.FATAL; }
  const cfg = loadRunnerConfig(REPO);
  cfg.base_branch = resolveBaseBranch(REPO, cfg);
  const scope = {
    only: new Set(opts.only),
    concurrency: Math.max(1, opts.concurrency || cfg.concurrency),
    maxItems: Math.max(1, opts.maxItems || cfg.max_items),
    budget: opts.budget != null ? opts.budget : (cfg.sprint_budget_usd ?? null),
  };

  const all = backlog.loadAll(REPO);
  const unknownIds = [...scope.only].filter((id) => !all.some((s) => s.id === id));
  if (unknownIds.length) { console.error(`--only names unknown item(s): ${unknownIds.join(', ')}`); return EXIT.FATAL; }

  if (opts.dryRun) {
    const base = ensureBaseBranch(cfg, REPO, { dryRun: true });
    if (!base.ok) { console.error(base.error); return EXIT.FATAL; }
    console.log(`DRY RUN — nothing is spent, nothing is written.`);
    console.log(`base: ${cfg.base_branch}${base.created ? ' (would be created)' : ''}${base.switchFrom ? ` (would switch from ${base.switchFrom})` : ''} | parallelism: ${scope.concurrency} | batch: ${scope.maxItems} | budget: ${scope.budget != null ? `$${scope.budget}` : 'none'} | model: ${cfg.model}/${cfg.effort}`);
    console.log(`scope: ${scope.only.size ? [...scope.only].join(', ') : 'every ready item'}`);
    const ratify = ratifyScoped(all, scope.only, { apply: false });
    if (ratify.length) console.log(`would ratify draft -> ready (DoR passes): ${ratify.join(', ')}`);
    const notReady = all.filter((s) => scope.only.has(s.id) && s.status === 'draft' && !ratify.includes(s.id));
    for (const s of notReady) console.log(`  !! ${s.id} is draft and FAILS the Definition of Ready: ${backlog.dorCheck({ ...s, status: 'ready' }).problems.join('; ')}`);

    // Selection as the sprint will see it — after ratification — computed in
    // memory so the preview writes nothing.
    const simulated = all.map((s) => (ratify.includes(s.id) ? { ...s, status: 'ready' } : s));
    const only = scope.only.size ? scope.only : null;
    const selected = backlog.selectForRun(simulated, Number.MAX_SAFE_INTEGER, only);
    const inScope = simulated.filter((s) => !only || only.has(s.id));
    const stranded = backlog.diagnoseStranded(inScope, new Set(selected.map((s) => s.id)));
    console.log(`will build (dependency order, ${scope.concurrency} at a time): ${backlog.topoSort(selected).map((s) => s.id).join(' -> ') || 'nothing'}`);
    for (const s of stranded) console.log(`  !! STRANDED ${s.id} ${s.title}: ${s.reasons.join('; ')}`);
    const skipped = inScope.filter((s) => ['done', 'blocked', 'needs-review', 'in-progress'].includes(s.status));
    for (const s of skipped) console.log(`  -- ${s.id} is ${s.status}${s.status === 'needs-review' ? ' (will be integrated)' : s.status === 'blocked' ? ' (will be decided or parked)' : ''}`);

    if (selected.length && !ratify.length) {
      console.log('\n--- builder preview ---');
      const args = [path.join(__dirname, 'run-backlog.js'), '--dry-run', '--concurrency', String(scope.concurrency), '--max-items', String(scope.maxItems)];
      if (only) args.push('--only', [...only].join(','));
      spawnSync(process.execPath, args, { cwd: REPO, stdio: 'inherit' });
    } else if (selected.length) {
      console.log('(prompt preview available once the ratified items are ready — the first live cycle)');
    }
    return EXIT.DRAINED;
  }

  // Single instance per repo.
  const f = files();
  const other = readPid(f.pid);
  if (other && other !== process.pid && pidAlive(other)) {
    console.error(`A sprint runner is already running here (pid ${other}). Use --status or --stop.`);
    return EXIT.FATAL;
  }
  u.ensureDir(u.runsDir(REPO));
  fs.writeFileSync(f.pid, String(process.pid));

  let state = loadState();
  recoverInFlight(state, cfg);
  state = beginSprint(state, process.env.HARNESS_SPRINT_ID || `${u.dateString()}-${process.pid}`);
  saveState(state);

  const base = ensureBaseBranch(cfg);
  if (!base.ok) { console.error(base.error); try { fs.unlinkSync(f.pid); } catch { /* gone */ } return EXIT.FATAL; }

  const ratified = ratifyScoped(all, scope.only);
  if (ratified.length) {
    backlog.regenIndex(REPO);
    await integrate.commitBookkeeping(REPO, `chore(backlog): ratify items ${ratified.join(', ')} to ready\n\nActor: sprint runner — items are in the owner-given sprint scope and pass the Definition of Ready.`);
    log(`[ratify] draft -> ready: ${ratified.join(', ')}`);
  }

  const ctx = { cfg, state, scope, runSession: makeSessionRunner(cfg, state) };
  log(`[sprint] pid ${process.pid} | sprint ${state.sprintId} | scope ${scope.only.size ? [...scope.only].join(',') : 'all ready'} | parallelism ${scope.concurrency} | base ${cfg.base_branch} | model ${cfg.model}/${cfg.effort} | budget ${scope.budget != null ? `$${scope.budget}` : 'none'}`);

  for (;;) {
    state.cycles += 1;
    try {
      const outcome = await cycle(ctx);
      saveState(state);
      if (outcome.finished) {
        const report = writeReport(ctx, outcome);
        backlog.regenIndex(REPO);
        await integrate.commitBookkeeping(REPO, `chore(backlog): sprint ${state.sprintId} report\n\nActor: sprint runner.`);
        await integrate.pushBase(REPO, cfg);
        log(`[sprint] ${outcome.budgetOut ? 'budget exhausted' : 'scope drained'} — report: ${path.relative(REPO, report)}`);
        break;
      }
    } catch (err) {
      // A cycle must never take the runner down: the next one re-reads all
      // state from disk, so a transient git/fs/session error costs one poll.
      log(`[sprint] cycle error (continuing): ${err && err.message}`);
    }
    if (opts.once) break;
    await sleep(opts.poll * 1000);
  }

  try { fs.unlinkSync(f.pid); } catch { /* gone */ }
  return EXIT.DRAINED;
}

if (require.main === module) {
  // SIGTERM means RELOAD (restart under the keepalive with new code); exit 0 is
  // reserved for "drained", which tells sprint.sh to stop for good. SIGINT is a
  // real stop — `--stop` kills the keepalive first, then sends SIGINT here.
  const cleanup = () => { try { fs.unlinkSync(files().pid); } catch { /* gone */ } };
  process.on('SIGTERM', () => { cleanup(); process.exit(EXIT.RELOAD); });
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  main().then((code) => process.exit(code)).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { cycle, makeSessionRunner, builderAlive, recoverInFlight, baseSha, ensureBaseBranch, ratifyScoped, beginSprint, parseArgs, EXIT };
