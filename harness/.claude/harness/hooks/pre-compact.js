#!/usr/bin/env node
/**
 * PreCompact hook — record that compaction happened so state can be
 * reconstructed, and note it in today's session file.
 */
'use strict';

const path = require('path');
const u = require('../lib/utils');

function main() {
  u.readStdinJson();
  const dir = u.projectDir();
  u.appendFile(path.join(u.sessionsDir(dir), 'compaction-log.txt'), `[${u.dateTimeString()}] context compaction\n`);
  const sessionFile = path.join(u.sessionsDir(dir), `${u.dateString()}-session.md`);
  if (u.exists(sessionFile)) {
    u.appendFile(sessionFile, `\n> [harness] Compaction at ${u.timeString()} — context was summarized.\n`);
  }
  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/pre-compact] ' + e.message); process.exit(0); }
