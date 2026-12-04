#!/usr/bin/env node
/**
 * Headless Claude Code session wrapper.
 *
 * Battle-tested mechanics (ported from a long-run production queue runner):
 *  - stream-json narration: one compact log line per tool call, so a healthy
 *    90-minute session is distinguishable from a hang (post-mortem: a healthy
 *    silent session was once manually killed 36 minutes in).
 *  - completion watchdog: the agent's LAST step is writing the result file; if
 *    the process lingers after that (stuck background task), terminate after a
 *    grace period and treat the session as finished.
 *  - hard wall-clock timeout (SIGKILL) as the outer bound.
 *  - rate-limit detection on the output stream.
 *  - bounded output buffer (a multi-hour transcript must not grow unbounded).
 *  - finite background-task wait ceiling at exit (a "wait forever" default once
 *    wedged finished sessions until manual restart).
 *
 * The agent reports its outcome by writing .claude-harness-result.json in its
 * worktree — that file, not the transcript, is the runner's source of truth.
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const u = require('../../lib/utils');

const RESULT_FILE = '.claude-harness-result.json';
const OUTPUT_CAP = 500_000;

const RATE_LIMIT_RE = /session limit|usage limit|rate.?limit|overloaded|too many requests|quota (?:exceeded|exhausted)|insufficient_quota/;

// Registry of in-flight children so a SIGINT/SIGTERM on the runner can kill
// them instead of orphaning token-burning sessions.
const activeChildren = new Set();

function killAll(signal = 'SIGKILL') {
  for (const child of activeChildren) {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

/** One compact narration line per stream event. Best-effort — never throws. */
function narrate(evt, logLine) {
  const oneLine = (s, n) => String(s).replace(/\s+/g, ' ').trim().slice(0, n);
  try {
    if (evt.type === 'assistant' && Array.isArray(evt.message && evt.message.content)) {
      for (const block of evt.message.content) {
        if (block.type === 'tool_use') {
          const inp = block.input || {};
          const hint = inp.description || inp.subagent_type || inp.command || inp.file_path || '';
          logLine(`> ${block.name}${hint ? ` — ${oneLine(hint, 90)}` : ''}`);
        } else if (block.type === 'text' && block.text && block.text.trim()) {
          logLine(`. ${oneLine(block.text, 140)}`);
        }
      }
    } else if (evt.type === 'result') {
      logLine(`= result (${evt.subtype || '?'}): ${oneLine(evt.result || '', 160)}`);
    }
  } catch { /* narration must never take the session down */ }
}

/**
 * Run one headless session.
 * opts: { claudeBin, prompt, cwd, timeoutMs, maxTurns, allowedTools,
 *         model, effort,               — "inherit"/null omits the flag
 *         narrate, label,              — live narration to console
 *         watchdogPollMs, watchdogGraceMs }
 * @returns {Promise<{ok, timedOut, finishedByWatchdog, rateLimited, exitCode,
 *                    costUsd, numTurns, resultText}>}
 */
function runSession(opts) {
  const {
    claudeBin, prompt, cwd, timeoutMs, maxTurns, allowedTools,
    model, effort, label = '',
    watchdogPollMs = 30_000, watchdogGraceMs = 90_000,
  } = opts;

  return new Promise((resolve) => {
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json',
      '--verbose',
      '--max-turns', String(maxTurns),
      '--permission-mode', 'acceptEdits',
      '--no-session-persistence',
    ];
    if (model && model !== 'inherit') args.push('--model', model);
    if (effort && effort !== 'inherit') args.push('--effort', effort);
    if (allowedTools && allowedTools.length) args.push('--allowedTools', allowedTools.join(','));

    const logLine = (msg) => u.log(`  [${label}] ${msg}`);

    const child = spawn(claudeBin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: cwd,
        // Finite ceiling for background-task waits at exit; "wait forever"
        // wedges sessions whose work is already committed.
        CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || '900000',
        // Codebase graph privacy contract (lib/graph.js): a session that calls
        // graphify itself must never pick an LLM provider from an ambient API key.
        GRAPHIFY_BACKEND: process.env.GRAPHIFY_BACKEND || 'none',
        GRAPHIFY_QUERY_LOG_DISABLE: '1',
      },
    });
    activeChildren.add(child);

    let output = '';
    let lineBuf = '';
    let timedOut = false;
    let finishedByWatchdog = false;
    let resultEvt = null;

    const keep = (chunk) => {
      output += chunk;
      if (output.length > OUTPUT_CAP) output = output.slice(-(OUTPUT_CAP - 100_000));
    };

    child.stdout.on('data', (d) => {
      const s = d.toString();
      keep(s);
      lineBuf += s;
      let nl;
      while ((nl = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const evt = JSON.parse(line);
          if (evt.type === 'result') resultEvt = evt;
          if (opts.narrate) narrate(evt, logLine);
        } catch { if (opts.narrate) logLine(`| ${line.slice(0, 160)}`); }
      }
    });
    child.stderr.on('data', (d) => { keep(d.toString()); });

    // Outer bound: hard timeout.
    const timer = setTimeout(() => {
      timedOut = true;
      logLine(`TIMEOUT after ${Math.round(timeoutMs / 60000)} min — killing session.`);
      try { child.kill('SIGKILL'); } catch { /* gone */ }
    }, timeoutMs);

    // Completion watchdog: writing the result file is the agent's mandated
    // LAST step. If the file exists and the process lingers, it is stuck on a
    // background task, not on work.
    let resultSeenAt = null;
    const resultPath = path.join(cwd, RESULT_FILE);
    const watchdog = setInterval(() => {
      try {
        if (!fs.existsSync(resultPath)) { resultSeenAt = null; return; }
        if (!resultSeenAt) {
          resultSeenAt = Date.now();
          logLine(`result file detected — giving the session ${Math.round(watchdogGraceMs / 1000)}s to exit on its own.`);
        } else if (Date.now() - resultSeenAt > watchdogGraceMs) {
          finishedByWatchdog = true;
          logLine('session finished its work but did not exit (lingering background task?) — terminating; treating as done.');
          try { child.kill('SIGTERM'); } catch { /* gone */ }
          const hardKill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 15_000);
          if (hardKill.unref) hardKill.unref();
        }
      } catch { /* fs hiccup — re-check next tick */ }
    }, watchdogPollMs);

    child.on('error', (err) => {
      activeChildren.delete(child);
      clearTimeout(timer);
      clearInterval(watchdog);
      resolve({
        ok: false, timedOut, finishedByWatchdog, rateLimited: false, exitCode: -1,
        costUsd: 0, numTurns: 0, resultText: `spawn failed: ${err.message}`,
      });
    });

    child.on('close', (code) => {
      activeChildren.delete(child);
      clearTimeout(timer);
      clearInterval(watchdog);
      const lower = output.toLowerCase();
      resolve({
        ok: (code === 0 || finishedByWatchdog) && !timedOut,
        timedOut,
        finishedByWatchdog,
        rateLimited: code !== 0 && !finishedByWatchdog && RATE_LIMIT_RE.test(lower),
        exitCode: code,
        costUsd: resultEvt ? (resultEvt.total_cost_usd || 0) : 0,
        numTurns: resultEvt ? (resultEvt.num_turns || 0) : 0,
        resultText: resultEvt ? (resultEvt.result || '') : output.slice(-2000),
      });
    });
  });
}

/** Read the agent-written result file from a worktree. Null if absent/invalid. */
function readResultFile(worktreePath) {
  const r = u.readJson(path.join(worktreePath, RESULT_FILE));
  if (!r || typeof r !== 'object') return null;
  if (!['completed', 'blocked'].includes(r.status)) return null;
  return r;
}

module.exports = { runSession, readResultFile, killAll, RESULT_FILE };
