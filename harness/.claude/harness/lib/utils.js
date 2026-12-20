#!/usr/bin/env node
/**
 * Shared cross-platform utilities for all harness scripts.
 * Zero dependencies. Fail-open: helpers return null/[] instead of throwing,
 * so a broken hook never blocks the user's session.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

const isWindows = process.platform === 'win32';

// ---------- paths ----------

function projectDir() {
  return process.env.CLAUDE_PROJECT_DIR || process.cwd();
}
function claudeDir(dir) { return path.join(dir || projectDir(), '.claude'); }
function sessionsDir(dir) { return path.join(claudeDir(dir), 'sessions'); }
function backlogDir(dir) { return path.join(claudeDir(dir), 'backlog'); }
function runsDir(dir) { return path.join(backlogDir(dir), 'runs'); }
function tempDir() { return os.tmpdir(); }

// ---------- fs ----------

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }
function exists(p) { try { return fs.existsSync(p); } catch { return false; } }
function readFile(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }
function readJson(p) {
  const c = readFile(p);
  if (c == null) return null;
  try { return JSON.parse(c); } catch { return null; }
}
function writeFile(p, content) { ensureDir(path.dirname(p)); fs.writeFileSync(p, content); }
function writeJson(p, obj) { writeFile(p, JSON.stringify(obj, null, 2) + '\n'); }
function appendFile(p, content) { ensureDir(path.dirname(p)); fs.appendFileSync(p, content); }
function listFiles(dir, extFilter) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => !extFilter || f.endsWith(extFilter))
      .map((f) => path.join(dir, f))
      .filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  } catch { return []; }
}

// ---------- time ----------

function dateString(d = new Date()) { return d.toISOString().slice(0, 10); }
function timeString(d = new Date()) { return d.toTimeString().slice(0, 5); }
function dateTimeString(d = new Date()) { return d.toISOString().replace('T', ' ').slice(0, 19); }

// ---------- shell ----------

function commandExists(cmd) {
  try {
    execSync(isWindows ? `where ${cmd}` : `command -v ${cmd}`, { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

function run(cmd, opts = {}) {
  try {
    const output = execSync(cmd, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: opts.cwd || projectDir(),
      timeout: opts.timeout || 60000,
      maxBuffer: 16 * 1024 * 1024,
      env: opts.env || process.env,
    });
    return { ok: true, output: (output || '').trim(), code: 0 };
  } catch (e) {
    return { ok: false, output: (((e.stdout || '') + '\n' + (e.stderr || ''))).trim(), code: e.status ?? 1 };
  }
}

// ---------- git ----------

function isGitRepo(cwd) { return run('git rev-parse --git-dir', { cwd }).ok; }

function gitModifiedFiles(cwd) {
  const tracked = run('git diff --name-only HEAD', { cwd });
  const untracked = run('git ls-files --others --exclude-standard', { cwd });
  const all = []
    .concat(tracked.ok ? tracked.output.split('\n') : [])
    .concat(untracked.ok ? untracked.output.split('\n') : []);
  return [...new Set(all.filter(Boolean))];
}

function defaultBranch(cwd) {
  const r = run('git symbolic-ref refs/remotes/origin/HEAD', { cwd });
  if (r.ok && r.output) return r.output.replace('refs/remotes/origin/', '');
  for (const b of ['main', 'master']) {
    if (run(`git show-ref --verify --quiet refs/heads/${b}`, { cwd }).ok) return b;
  }
  return 'main';
}

// ---------- hook I/O ----------

/** Read the JSON payload Claude Code pipes to a hook's stdin. {} on failure. */
function readStdinJson() {
  try {
    const data = fs.readFileSync(0, 'utf8');
    return data && data.trim() ? JSON.parse(data) : {};
  } catch { return {}; }
}

function log(msg) { console.error(msg); }

// ---------- minimal YAML frontmatter ----------

/**
 * Parse the harness's YAML subset: flat `key: value`, one nesting level,
 * `- item` lists, inline `[a, b]` lists. Generated files conform to this;
 * it is NOT a general YAML parser.
 */
function parseSimpleYaml(text) {
  const root = {};
  let openKey = null;   // last top-level key opened with empty value
  let openObj = null;   // object being filled at one nesting level
  for (const raw of (text || '').split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.match(/^ */)[0].length;
    const line = raw.trim();
    if (line.startsWith('- ')) {
      if (openKey != null) {
        if (!Array.isArray(root[openKey])) root[openKey] = [];
        root[openKey].push(parseScalar(line.slice(2)));
      }
      continue;
    }
    const m = line.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!m) continue;
    const [, key, rest] = m;
    if (indent === 0) {
      if (rest === '') { root[key] = {}; openKey = key; openObj = root[key]; }
      else { root[key] = parseScalar(rest); openKey = key; openObj = null; }
    } else if (openObj && typeof openObj === 'object' && !Array.isArray(openObj)) {
      if (rest !== '') openObj[key] = parseScalar(rest);
    }
  }
  return root;
}

function parseScalar(s) {
  const v = s.trim().replace(/^["']|["']$/g, '');
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~' || v === '') return null;
  if (/^\[.*\]$/.test(v)) {
    return v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  }
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/** Split "---\n<yaml>\n---\n<body>" -> { meta, body }. meta is {} if absent. */
function frontmatter(content) {
  const m = (content || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: content || '' };
  return { meta: parseSimpleYaml(m[1]), body: m[2] };
}

/** Serialize a flat-ish object back to the YAML subset. */
function toSimpleYaml(obj, indent = 0) {
  const pad = ' '.repeat(indent);
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      out += `${pad}${k}:${v.length ? '' : ' []'}\n`;
      for (const item of v) out += `${pad}  - ${item}\n`;
    } else if (v && typeof v === 'object') {
      out += `${pad}${k}:\n${toSimpleYaml(v, indent + 2)}`;
    } else {
      out += `${pad}${k}: ${v === null ? 'null' : v}\n`;
    }
  }
  return out;
}

// ---------- code scanning ----------

const DEBUG_PATTERNS = [
  { exts: ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte'], re: /console\.(log|debug)\(|(^|\s)debugger\b/ },
  { exts: ['.py'], re: /(^|\s)print\(|breakpoint\(\)|pdb\.set_trace/ },
  { exts: ['.go'], re: /fmt\.Print(ln|f)?\(/ },
  { exts: ['.rs'], re: /\bdbg!\(/ },
  { exts: ['.php'], re: /var_dump\(|\bdd\(/ },
  { exts: ['.rb'], re: /binding\.pry|\bpp\s/ },
];

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /ghp_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Return [{line, text}] for debug statements matching the file's language. */
function scanDebugArtifacts(filePath, content) {
  const ext = path.extname(filePath).toLowerCase();
  const rule = DEBUG_PATTERNS.find((r) => r.exts.includes(ext));
  if (!rule) return [];
  const hits = [];
  (content || '').split('\n').forEach((text, i) => {
    if (rule.re.test(text)) hits.push({ line: i + 1, text: text.trim().slice(0, 120) });
  });
  return hits;
}

/** Return [{line, text}] for likely hardcoded secrets. Skips obvious templates. */
function scanSecrets(filePath, content) {
  const base = path.basename(filePath);
  if (/\.example$|\.sample$|\.template$/.test(base)) return [];
  const hits = [];
  (content || '').split('\n').forEach((text, i) => {
    if (SECRET_PATTERNS.some((re) => re.test(text))) {
      hits.push({ line: i + 1, text: text.trim().slice(0, 80) });
    }
  });
  return hits;
}

module.exports = {
  isWindows,
  projectDir, claudeDir, sessionsDir, backlogDir, runsDir, tempDir,
  ensureDir, exists, readFile, readJson, writeFile, writeJson, appendFile, listFiles,
  dateString, timeString, dateTimeString,
  commandExists, run,
  isGitRepo, gitModifiedFiles, defaultBranch,
  readStdinJson, log,
  parseSimpleYaml, frontmatter, toSimpleYaml,
  scanDebugArtifacts, scanSecrets,
};
