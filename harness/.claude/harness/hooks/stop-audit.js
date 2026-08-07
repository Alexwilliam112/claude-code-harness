#!/usr/bin/env node
/**
 * Stop hook — final safety audit over modified files before the turn ends.
 * Blocks ONLY for likely hardcoded secrets (exit 2 makes Claude continue and
 * fix). Everything else stays silent here — post-edit already nags about
 * debug artifacts. Guarded by stop_hook_active to prevent loops.
 */
'use strict';

const path = require('path');
const u = require('../lib/utils');

const MAX_FILES = 25;
const SCAN_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.php', '.rb', '.java', '.kt', '.json', '.yml', '.yaml', '.env', '.sh', '.tf'];

function main() {
  const payload = u.readStdinJson();
  if (payload.stop_hook_active) process.exit(0); // never loop

  const dir = u.projectDir();
  if (!u.isGitRepo(dir)) process.exit(0);

  const findings = [];
  for (const rel of u.gitModifiedFiles(dir).slice(0, MAX_FILES)) {
    const ext = path.extname(rel).toLowerCase();
    if (!SCAN_EXTS.includes(ext) && !rel.includes('.env')) continue;
    const abs = path.join(dir, rel);
    const hits = u.scanSecrets(abs, u.readFile(abs));
    for (const h of hits.slice(0, 3)) findings.push(`${rel}:${h.line}  ${h.text}`);
  }

  if (findings.length) {
    u.log('[harness] LIKELY HARDCODED SECRETS in modified files — fix before finishing (move to env vars; if a real secret was written, tell the user to rotate it):');
    u.log(findings.slice(0, 10).join('\n'));
    process.exit(2);
  }
  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/stop-audit] ' + e.message); process.exit(0); }
