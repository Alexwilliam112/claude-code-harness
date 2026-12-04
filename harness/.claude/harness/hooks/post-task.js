#!/usr/bin/env node
/**
 * PostToolUse(Task|Agent) hook — subagent & context economy nudges:
 *  1. Steer away from `general-purpose` spawns: it inherits the full session
 *     model; the harness agents carry cheaper pinned models (agents-config).
 *  2. Transcript-size warning: subagent-heavy sessions are the ones that blow
 *     past the ~150k-context cost cliff; suggest /compact (or /clear) once.
 * Both fire at most once per session (marker files). Exit 2 feeds stderr back
 * to Claude as guidance after the tool has already run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const u = require('../lib/utils');

const CONTEXT_NUDGE_MB = parseFloat(process.env.CONTEXT_NUDGE_MB || '10');

/** True the first time `kind` is seen this session; false after. */
function once(sessionId, kind) {
  const marker = path.join(u.tempDir(), `claude-harness-${kind}-${sessionId || 'default'}`);
  if (u.exists(marker)) return false;
  u.writeFile(marker, '1');
  return true;
}

function main() {
  const payload = u.readStdinJson();
  const messages = [];

  const agentType = String((payload.tool_input || {}).subagent_type || '').toLowerCase();
  if (agentType === 'general-purpose' && once(payload.session_id, 'gp-nudge')) {
    messages.push('[harness] general-purpose subagent spawned — it inherits the full session model. Recon belongs to the explorer agent (pinned sonnet). See .claude/rules/orchestration.md (delegation economy).');
  }

  try {
    const tp = payload.transcript_path;
    if (tp && u.exists(tp)) {
      const mb = fs.statSync(tp).size / (1024 * 1024);
      if (mb >= CONTEXT_NUDGE_MB && once(payload.session_id, 'ctx-nudge')) {
        messages.push(`[harness] transcript ~${mb.toFixed(0)}MB — this session is likely past the ~150k-context cost cliff. At the next phase boundary, suggest /compact (same task) or /clear (switching tasks) to the user.`);
      }
    }
  } catch { /* fail open */ }

  if (messages.length) {
    u.log(messages.join('\n\n'));
    process.exit(2);
  }
  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/post-task] ' + e.message); process.exit(0); }
