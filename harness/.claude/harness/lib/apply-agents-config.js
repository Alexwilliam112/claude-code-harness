#!/usr/bin/env node
/**
 * Apply .claude/agents-config.json to the agent definition files.
 *
 * agents-config.json is the per-repo source of truth for agent model/effort.
 * This script stamps the `model:` frontmatter field into .claude/agents/*.md
 * ("inherit" removes the field so the agent uses the session model). Effort is
 * advisory metadata consumed by commands that spawn agents.
 *
 * Usage: node apply-agents-config.js [--dry-run]
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('./utils');
const { loadAgentsConfig } = require('./manifest');

function applyModelToAgentFile(file, model, dryRun) {
  const content = u.readFile(file);
  if (content == null) return { file, changed: false, reason: 'unreadable' };
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { file, changed: false, reason: 'no frontmatter' };
  let [, head, body] = m;

  const hasModel = /^model:.*$/m.test(head);
  let newHead = head;
  if (model === 'inherit' || !model) {
    if (hasModel) newHead = head.split('\n').filter((l) => !/^model:/.test(l)).join('\n');
  } else if (hasModel) {
    newHead = head.replace(/^model:.*$/m, `model: ${model}`);
  } else {
    newHead = `${head}\nmodel: ${model}`;
  }
  if (newHead === head) return { file, changed: false };
  if (!dryRun) fs.writeFileSync(file, `---\n${newHead}\n---\n${body}`);
  return { file, changed: true, model: model || 'inherit' };
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const dir = u.projectDir();
  const cfg = loadAgentsConfig(dir);
  const agentsDir = path.join(u.claudeDir(dir), 'agents');
  const files = u.listFiles(agentsDir, '.md');
  if (!files.length) { console.log('No agent files found in ' + agentsDir); return; }

  const results = [];
  for (const file of files) {
    const name = path.basename(file, '.md');
    const settings = { ...cfg.defaults, ...(cfg.agents[name] || {}) };
    results.push(applyModelToAgentFile(file, settings.model, dryRun));
  }
  for (const r of results) {
    if (r.changed) console.log(`${dryRun ? '[dry-run] ' : ''}updated ${path.basename(r.file)} -> model: ${r.model}`);
  }
  const changed = results.filter((r) => r.changed).length;
  console.log(`${changed}/${results.length} agent files ${dryRun ? 'would be ' : ''}updated.`);
}

if (require.main === module) main();
module.exports = { applyModelToAgentFile };
