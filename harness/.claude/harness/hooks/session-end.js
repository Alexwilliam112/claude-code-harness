#!/usr/bin/env node
/**
 * SessionEnd hook — persist session state for continuity and flag
 * substantial sessions as candidates for /learn pattern extraction.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../lib/utils');

const MIN_MESSAGES_FOR_LEARN = 10;

function main() {
  const payload = u.readStdinJson();
  const dir = u.projectDir();
  const file = path.join(u.sessionsDir(dir), `${u.dateString()}-session.md`);
  const now = u.timeString();

  if (u.exists(file)) {
    const content = u.readFile(file) || '';
    u.writeFile(file, content.replace(/\*\*Last updated:\*\*.*/, `**Last updated:** ${now}`));
  } else {
    u.writeFile(file, `# Session: ${u.dateString()}
**Started:** ${now}
**Last updated:** ${now}

## Current state
<!-- What was being worked on; filled in by Claude via /checkpoint or on request -->

### Completed
-

### In progress
-

### Key decisions
-

### Notes for next session
-
`);
  }

  // Continuous learning: flag long sessions for pattern extraction.
  try {
    const transcript = payload.transcript_path;
    if (transcript && fs.existsSync(transcript)) {
      const content = fs.readFileSync(transcript, 'utf8');
      const messages = (content.match(/"type":"user"/g) || []).length;
      if (messages >= MIN_MESSAGES_FOR_LEARN) {
        u.appendFile(file, `\n> [harness] Session had ${messages} user messages — consider /learn to extract reusable patterns.\n`);
      }
    }
  } catch { /* fail open */ }

  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/session-end] ' + e.message); process.exit(0); }
