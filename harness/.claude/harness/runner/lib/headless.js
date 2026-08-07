#!/usr/bin/env node
/**
 * Headless Claude Code session wrapper: spawn `claude -p`, enforce a hard
 * wall-clock timeout, capture the final JSON result. The agent reports its
 * outcome by writing .claude-harness-result.json in its worktree — that file
 * (not the transcript) is the runner's source of truth.
 */
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const u = require('../../lib/utils');

const RESULT_FILE = '.claude-harness-result.json';

/**
 * Run one headless session.
 * @returns {Promise<{ok, timedOut, exitCode, costUsd, numTurns, resultText, raw}>}
 */
function runSession({ claudeBin, prompt, cwd, timeoutMs, maxTurns, allowedTools }) {
  return new Promise((resolve) => {
    const args = [
      '-p', prompt,
      '--output-format', 'json',
      '--max-turns', String(maxTurns),
      '--permission-mode', 'acceptEdits',
    ];
    if (allowedTools && allowedTools.length) {
      args.push('--allowedTools', allowedTools.join(','));
    }

    const child = spawn(claudeBin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
    });

    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 10000);
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, timedOut, exitCode: -1, costUsd: 0, numTurns: 0, resultText: `spawn failed: ${err.message}`, raw: null });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let parsed = null;
      try { parsed = JSON.parse(stdout); } catch { /* non-JSON output */ }
      resolve({
        ok: code === 0 && !timedOut,
        timedOut,
        exitCode: code,
        costUsd: parsed ? (parsed.total_cost_usd || 0) : 0,
        numTurns: parsed ? (parsed.num_turns || 0) : 0,
        resultText: parsed ? (parsed.result || '') : (stderr || stdout).slice(-2000),
        raw: parsed,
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

module.exports = { runSession, readResultFile, RESULT_FILE };
