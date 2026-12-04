#!/usr/bin/env node
/**
 * SessionStart hook — inject a compact project briefing as context:
 * detected profile, manifest rigor tier, latest session memory, pending
 * decisions parked by sprint runs, a live sprint, and backlog state. Never blocks.
 */
'use strict';

const path = require('path');
const u = require('../lib/utils');
const { loadProfile, summarize } = require('../lib/detect');
const { loadManifest, manifestSummary } = require('../lib/manifest');

function latestSessionFile(dir, maxAgeDays = 7) {
  const files = u.listFiles(u.sessionsDir(dir), '.md')
    .map((f) => { try { return { f, m: require('fs').statSync(f).mtimeMs }; } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => b.m - a.m);
  if (!files.length) return null;
  const ageDays = (Date.now() - files[0].m) / 86400000;
  return ageDays <= maxAgeDays ? files[0].f : null;
}

function pendingDecisionFiles(dir) {
  return u.listFiles(u.runsDir(dir), '.md').filter((f) => path.basename(f).includes('DECISIONS'));
}

function backlogCounts(dir) {
  const files = u.listFiles(u.backlogDir(dir), '.md').filter((f) => !/^BACKLOG\.md$/i.test(path.basename(f)));
  const counts = {};
  for (const f of files) {
    const { meta } = u.frontmatter(u.readFile(f) || '');
    if (!meta.id) continue;
    counts[meta.status || 'unknown'] = (counts[meta.status || 'unknown'] || 0) + 1;
  }
  return counts;
}

function main() {
  u.readStdinJson(); // consume payload
  const dir = u.projectDir();
  const lines = ['[harness] Project briefing:'];

  try {
    const profile = loadProfile({ dir });
    lines.push(summarize(profile).split('\n').map((l) => '  ' + l).join('\n'));
  } catch (e) {
    lines.push('  profile detection failed: ' + e.message);
  }

  const manifest = loadManifest(dir);
  if (manifest.exists) {
    lines.push('  manifest: ' + manifestSummary(dir));
    lines.push('  (full architecture doc: .claude/ARCHITECTURE.md — read it before structural work)');
  } else {
    lines.push('  manifest: MISSING — no .claude/ARCHITECTURE.md. Suggest the user runs /init-harness to set up this repo (stack & architecture capture, rigor tier, dev.sh). Rigor defaults to "standard" until then.');
  }

  const session = latestSessionFile(dir);
  if (session) {
    lines.push(`  previous session state: ${path.relative(dir, session)} — read it if resuming prior work.`);
  }

  const decisions = pendingDecisionFiles(dir);
  if (decisions.length) {
    lines.push(`  decisions parked by sprint runs: ${decisions.map((f) => path.relative(dir, f)).join(', ')} — suggest /sprint-review.`);
  }

  try {
    const graph = require('../lib/graph');
    const g = graph.status(dir);
    if (g.exists) {
      lines.push(`  codebase graph: graphify-out/ (built ${g.builtAt.slice(0, 16).replace('T', ' ')}${g.stale ? `, ${g.commitsSince} commit(s) behind — refresh: /graph build` : ''}) — orient with \`graphify query|path|explain\` before broad Grep; see the codebase-graph skill.`);
    } else if (g.available) {
      lines.push('  graphify is installed but no graph is built — /graph build (code-only, local) before large recon.');
    }
  } catch { /* graph is optional */ }

  const sprintPid = parseInt(u.readFile(path.join(u.runsDir(dir), '.supervisor.pid')) || '', 10);
  if (sprintPid > 0) {
    let alive = false;
    try { process.kill(sprintPid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
    if (alive) lines.push(`  a sprint is RUNNING (pid ${sprintPid}) — do not edit the backlog or the integration branch by hand; \`node .claude/harness/runner/supervise.js --status\`.`);
  }

  const counts = backlogCounts(dir);
  if (Object.keys(counts).length) {
    lines.push('  backlog: ' + Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', '));
  }

  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: lines.join('\n'),
    },
  }));
  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/session-start] ' + e.message); process.exit(0); }
