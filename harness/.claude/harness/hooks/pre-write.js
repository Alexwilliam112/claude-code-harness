#!/usr/bin/env node
/**
 * PreToolUse(Write) hook — block creation of stray documentation files.
 * Keeps docs consolidated: new .md/.txt files are only allowed in known
 * locations. Updating an existing file is always allowed.
 * Exit 2 blocks the call and shows stderr to Claude.
 */
'use strict';

const path = require('path');
const u = require('../lib/utils');

const ALLOWED_BASENAMES = new Set([
  'README.md', 'CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md', 'LICENSE.md',
  'CHANGELOG.md', 'SECURITY.md', 'PLAN.md', 'TODO.md', 'ARCHITECTURE.md',
]);

const ALLOWED_DIR_PARTS = ['.claude', 'docs', 'doc', 'documentation', '.github', 'skills', 'rules', 'commands', 'agents', 'memory', 'sessions', 'backlog'];

function main() {
  const payload = u.readStdinJson();
  const filePath = (payload.tool_input || {}).file_path || '';
  if (!filePath || !/\.(md|txt)$/i.test(filePath)) process.exit(0);
  if (u.exists(filePath)) process.exit(0); // updates are fine

  const base = path.basename(filePath);
  if (ALLOWED_BASENAMES.has(base)) process.exit(0);

  const rel = path.relative(u.projectDir(), filePath);
  const parts = rel.split(path.sep);
  if (parts.some((p) => ALLOWED_DIR_PARTS.includes(p))) process.exit(0);
  if (rel.startsWith('..')) process.exit(0); // outside project (scratchpad etc.)

  u.log(`[harness] BLOCKED: new doc file "${rel}" outside allowed locations.`);
  u.log('[harness] Put documentation in README.md or docs/, or ask the user if a new top-level doc is really wanted.');
  process.exit(2);
}

try { main(); } catch (e) { u.log('[harness/pre-write] ' + e.message); process.exit(0); }
