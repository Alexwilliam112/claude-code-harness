#!/usr/bin/env node
/**
 * PostToolUse(Edit|Write|MultiEdit) hook — profile-aware quality feedback:
 *  1. Auto-format the edited file with the project's formatter (silent).
 *  2. Typecheck and surface only errors mentioning the edited file.
 *  3. Warn about debug artifacts (console.log / print / dbg! ...).
 *  4. Strategic-compact counter: suggest /compact at phase boundaries.
 * Exit 2 (tool already ran) feeds stderr back to Claude as guidance.
 */
'use strict';

const path = require('path');
const u = require('../lib/utils');
const { loadProfile } = require('../lib/detect');

const COMPACT_THRESHOLD = parseInt(process.env.COMPACT_THRESHOLD || '50', 10);

const TYPECHECK_EXTS = {
  '.ts': true, '.tsx': true, '.mts': true, '.cts': true,
  '.py': true, '.go': true, '.rs': true,
};

function compactCounter(sessionId) {
  try {
    const file = path.join(u.tempDir(), `claude-harness-toolcount-${sessionId || 'default'}`);
    const count = (parseInt(u.readFile(file) || '0', 10) || 0) + 1;
    u.writeFile(file, String(count));
    if (count === COMPACT_THRESHOLD) return `[harness] ${count} edits this session — if you just finished exploration or a milestone, suggest /compact to the user before the next phase.`;
    if (count > COMPACT_THRESHOLD && count % 25 === 0) return `[harness] ${count} edits — checkpoint: /compact is worthwhile if earlier context is stale (/clear instead if the next task is unrelated).`;
  } catch { /* fail open */ }
  return null;
}

function main() {
  const payload = u.readStdinJson();
  const filePath = (payload.tool_input || {}).file_path || '';
  const messages = [];

  const compactMsg = compactCounter(payload.session_id);
  if (compactMsg) messages.push(compactMsg);

  if (filePath && u.exists(filePath)) {
    let profile = null;
    try { profile = loadProfile({}); } catch { /* ignore */ }
    const cmds = (profile && profile.commands) || {};
    const ext = path.extname(filePath).toLowerCase();

    // 1. auto-format (silent on success and on failure — formatting is best-effort)
    if (cmds.formatFile) {
      const fmtExts = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json', '.css', '.scss', '.vue', '.svelte', '.py', '.go', '.rs', '.php', '.rb'];
      if (fmtExts.includes(ext)) {
        u.run(cmds.formatFile.replace('{file}', JSON.stringify(filePath)), { timeout: 20000 });
      }
    }

    // 2. typecheck, filtered to this file
    if (cmds.typecheck && TYPECHECK_EXTS[ext]) {
      const r = u.run(cmds.typecheck, { timeout: 90000 });
      if (!r.ok && r.output) {
        const base = path.basename(filePath);
        const lines = r.output.split('\n').filter((l) => l.includes(base)).slice(0, 10);
        if (lines.length) {
          messages.push(`[harness] typecheck errors in ${base}:\n` + lines.join('\n'));
        }
      }
    }

    // 3. debug artifacts
    const hits = u.scanDebugArtifacts(filePath, u.readFile(filePath));
    if (hits.length) {
      const preview = hits.slice(0, 5).map((h) => `  ${h.line}: ${h.text}`).join('\n');
      messages.push(`[harness] debug statements in ${path.basename(filePath)} (remove before commit unless intentional):\n${preview}`);
    }
  }

  if (messages.length) {
    u.log(messages.join('\n\n'));
    process.exit(2);
  }
  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/post-edit] ' + e.message); process.exit(0); }
