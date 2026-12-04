#!/usr/bin/env node
/**
 * stdio proxy for an MCP server that emits over-escaped JSON.
 *
 *   node mcp-json-repair.js <server-binary> [args...]
 *
 * Why: devswarm v0.0.28 (latest release) writes several tool descriptors in
 * its `tools/list` reply escaped one level too deep — `{\"name\":\"run_swarm\",…}`
 * spliced raw into the array — so the line is invalid JSON and Claude Code
 * loads none of its tools. Upstream fix: justrach/devswarm PR #444 (open,
 * unmerged as of 2026-12-04).
 *
 * Contract — deliberately narrow:
 *   - stdin is piped to the server untouched; stderr passes through.
 *   - each stdout line that parses as JSON is forwarded byte-for-byte. Once
 *     upstream is fixed every line parses and this proxy is a pure pass-through.
 *   - a line that does NOT parse is repaired only by undoing ONE level of
 *     escaping on each object that starts `{\"` where JSON expects an object;
 *     the result must parse, else the original line is forwarded unchanged.
 *   - signals and exit code propagate.
 * Zero-dep.
 */
'use strict';

const { spawn } = require('child_process');

/** Unescape one JSON-string level starting at `start`, until braces balance. Returns {text, end} or null. */
function unescapeObjectAt(line, start) {
  let out = '';
  let depth = 0;
  let inString = false;
  let i = start;
  while (i < line.length) {
    let ch = line[i];
    if (ch === '\\') {
      const next = line[i + 1];
      if (next === '"') { ch = '"'; i += 2; }
      else if (next === '\\') { ch = '\\'; i += 2; }
      else { ch = line.slice(i, i + 2); i += 2; out += ch; continue; }
      // `ch` is now one unescaped character of the inner JSON.
      if (ch === '"') {
        // an unescaped quote toggles string state, unless it was escaped inside the inner string
        if (!(inString && out.endsWith('\\') && !out.endsWith('\\\\'))) inString = !inString;
      }
      out += ch;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) { out += ch; return { text: out, end: i + 1 }; } }
    }
    out += ch;
    i += 1;
  }
  return null;
}

/**
 * Repair over-escaped objects in a JSON line. Returns the repaired string, or
 * null when the line cannot be repaired into valid JSON.
 */
function repairLine(line) {
  let cur = line;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { JSON.parse(cur); return cur; } catch (e) {
      const m = /position (\d+)/.exec(e.message);
      if (!m) return null;
      const pos = Number(m[1]);
      // The defect: an object whose keys are escaped — `{\"` — at the failure point.
      const start = cur.lastIndexOf('{', pos);
      if (start === -1 || cur.slice(start, start + 3) !== '{\\"') return null;
      const fixed = unescapeObjectAt(cur, start);
      if (!fixed) return null;
      cur = cur.slice(0, start) + fixed.text + cur.slice(fixed.end);
    }
  }
  return null;
}

function main() {
  const [bin, ...args] = process.argv.slice(2);
  if (!bin) { process.stderr.write('usage: mcp-json-repair.js <server-binary> [args...]\n'); process.exit(2); }
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  process.stdin.pipe(child.stdin);
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let outLine = line;
      if (line.trim()) {
        try { JSON.parse(line); } catch {
          const fixed = repairLine(line);
          if (fixed) outLine = fixed;
        }
      }
      process.stdout.write(outLine + '\n');
    }
  });
  child.stdout.on('end', () => { if (buf) process.stdout.write(buf); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(signal ? 128 : (code || 0)));
  child.on('error', (e) => { process.stderr.write(`mcp-json-repair: ${e.message}\n`); process.exit(1); });
}

module.exports = { repairLine, unescapeObjectAt };
if (require.main === module) main();
