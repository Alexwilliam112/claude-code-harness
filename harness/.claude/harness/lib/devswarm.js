#!/usr/bin/env node
/**
 * devswarm — optional MCP server for parallel, read-only agent fan-out
 * (https://github.com/justrach/devswarm). A single Zig binary run as
 * `devswarm --mcp`; its tools spawn `claude` sub-sessions (run_agent,
 * run_swarm, …) and answer code-intelligence questions (blast_radius,
 * find_callers, …).
 *
 * Integration contract (why this file exists instead of a committed .mcp.json):
 *   - NEVER vendored or redistributed. The LICENSE file is AGPL-3.0 (the README
 *     says MIT — the conflict is unresolved upstream), so the harness only
 *     helps a user install the unmodified upstream binary for their own use.
 *   - PINNED + VERIFIED. install() downloads one pinned release and checks it
 *     against SHA-256 digests held HERE (cross-checked against the release's
 *     own .sha256 assets and GitHub's asset digests when pinned) — a swapped
 *     release asset fails closed.
 *   - REGISTERED PER USER, not per repo: `claude mcp add --scope local`, so a
 *     teammate without the binary never gets a failing server from git.
 *   - TELEMETRY OFF: it is on by default upstream; registration sets
 *     DEVSWARM_TELEMETRY=false and writes .devswarm/config.toml.
 *   - WRITE TOOLS DENIED in .claude/settings.json (merge_pr, push_branch, …):
 *     delivery goes through /sprint, whose gates and branch rules these would
 *     bypass.
 *   - RUN BEHIND lib/mcp-json-repair.js: v0.0.28 emits invalid JSON in
 *     tools/list (over-escaped descriptors, upstream PR #444 unmerged), so
 *     Claude Code would load ZERO tools. The proxy repairs only lines that fail
 *     to parse and is a pure pass-through once upstream is fixed.
 *
 * CLI: node devswarm.js status | install [--force] | register | telemetry-off
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const u = require('./utils');

const PIN = {
  repo: 'justrach/devswarm',
  version: 'v0.0.28', // released 2026-04-04; bump deliberately, with new digests
  sha256: {
    'aarch64-macos': 'e1349ac55d03c0f457e6c087ce73cce0273554184b7e2ea892ef23fed585c34c',
    'x86_64-macos': '30db6ff528d13a083564a62e80bada56db97a55291b14b26b2ee650d39ed8a27',
    'aarch64-linux': '38d756d3b70d3a92575093573d7eef0bcdecbec4ab58cc81b8b348ce0a8ba2bc',
    'x86_64-linux': '84173a27e51b5538db921e3a8386542341d325054bd5f465bdb633bd7953e721',
  },
};

/** Tools that write to git, GitHub or the issue tracker — denied in settings.json. */
const WRITE_TOOLS = [
  'merge_pr', 'push_branch', 'create_pr', 'create_branch', 'commit_with_context',
  'create_issue', 'update_issue', 'close_issue', 'create_issues_batch', 'close_issues_batch', 'link_issues',
  'set_repo', 'run_task', 'review_fix_loop', 'run_zig_infra',
];

const TELEMETRY_TOML = '[telemetry]\nenabled = false\n';

function platformAsset(platform = process.platform, arch = process.arch) {
  const cpu = { arm64: 'aarch64', x64: 'x86_64' }[arch];
  const osName = { darwin: 'macos', linux: 'linux' }[platform];
  return cpu && osName ? `${cpu}-${osName}` : null;
}

function binDir() { return process.env.HARNESS_BIN_DIR || path.join(os.homedir(), '.local', 'bin'); }

/** The devswarm binary to use: on PATH first, else the harness install location. */
function findBinary() {
  const r = u.run(process.platform === 'win32' ? 'where devswarm' : 'command -v devswarm');
  if (r.ok && r.output.trim()) return r.output.trim().split('\n')[0];
  const local = path.join(binDir(), 'devswarm');
  return u.exists(local) ? local : null;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function curlDownload(url, dest) {
  return u.run(`curl -fsSL --proto =https --max-time 120 -o ${JSON.stringify(dest)} ${JSON.stringify(url)}`, { timeout: 150000 });
}

/**
 * Download the pinned release for this platform, verify, install.
 * opts: { force, download(url, dest) -> {ok, output}, asset, expectedSha, dir } (injectable for tests)
 */
function install(opts = {}) {
  const asset = opts.asset || platformAsset();
  if (!asset) return { ok: false, error: `no devswarm release for ${process.platform}/${process.arch}` };
  const expected = opts.expectedSha || PIN.sha256[asset];
  if (!expected) return { ok: false, error: `no pinned digest for ${asset}` };
  const dir = opts.dir || binDir();
  const target = path.join(dir, 'devswarm');
  if (u.exists(target) && !opts.force) {
    const have = sha256File(target);
    return have === expected
      ? { ok: true, path: target, already: true }
      : { ok: false, error: `${target} exists with a different digest — refusing to overwrite (use --force after checking it)` };
  }
  const url = `https://github.com/${PIN.repo}/releases/download/${PIN.version}/devswarm-${asset}`;
  u.ensureDir(dir);
  const tmp = path.join(dir, `.devswarm-${process.pid}.download`);
  const dl = (opts.download || curlDownload)(url, tmp);
  if (!dl.ok || !u.exists(tmp)) {
    try { fs.unlinkSync(tmp); } catch { /* none */ }
    return { ok: false, error: `download failed: ${String(dl.output || '').slice(0, 300)}` };
  }
  const got = sha256File(tmp);
  if (got !== expected) {
    fs.unlinkSync(tmp);
    return { ok: false, error: `SHA-256 mismatch for ${asset}: expected ${expected}, got ${got} — nothing installed` };
  }
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, target);
  return { ok: true, path: target, version: PIN.version, url };
}

/** Write .devswarm/config.toml with telemetry disabled. Idempotent; never clobbers other settings. */
function telemetryOff(repoDir) {
  const file = path.join(repoDir, '.devswarm', 'config.toml');
  const cur = u.readFile(file);
  if (cur == null) { u.writeFile(file, TELEMETRY_TOML); return { file, changed: true }; }
  if (/^\[telemetry\][^[]*enabled\s*=\s*false/m.test(cur)) return { file, changed: false };
  if (/^\[telemetry\]/m.test(cur)) {
    const next = cur.replace(/^(\[telemetry\][^[]*?)enabled\s*=\s*\w+/m, '$1enabled = false');
    const out = next === cur ? cur.replace(/^\[telemetry\]\s*$/m, '[telemetry]\nenabled = false') : next;
    u.writeFile(file, out);
    return { file, changed: true };
  }
  u.writeFile(file, `${cur.replace(/\s*$/, '\n')}\n${TELEMETRY_TOML}`);
  return { file, changed: true };
}

/** The `claude mcp add` invocation for this repo (local scope = this user, this project). */
function registerCommand(repoDir, bin, claudeBin = 'claude') {
  const proxy = path.join(repoDir, '.claude', 'harness', 'lib', 'mcp-json-repair.js');
  return `${claudeBin} mcp add devswarm --scope local -e REPO_PATH=${JSON.stringify(repoDir)} -e DEVSWARM_TELEMETRY=false -- node ${JSON.stringify(proxy)} ${JSON.stringify(bin)} --mcp`;
}

function register(repoDir, opts = {}) {
  const bin = opts.bin || findBinary();
  if (!bin) return { ok: false, error: 'devswarm binary not found — run install first' };
  telemetryOff(repoDir);
  const runner = opts.run || ((cmd) => u.run(cmd, { cwd: repoDir, timeout: 60000 }));
  if (runner(`${opts.claudeBin || 'claude'} mcp get devswarm`).ok) return { ok: true, already: true };
  const res = runner(registerCommand(repoDir, bin, opts.claudeBin));
  return { ok: res.ok, output: res.output, command: registerCommand(repoDir, bin, opts.claudeBin) };
}

function status(repoDir) {
  const bin = findBinary();
  const asset = platformAsset();
  let pinned = null;
  if (bin && asset) { try { pinned = sha256File(bin) === PIN.sha256[asset]; } catch { pinned = null; } }
  const registered = u.commandExists('claude') ? u.run('claude mcp get devswarm', { cwd: repoDir, timeout: 30000 }).ok : null;
  const tele = u.readFile(path.join(repoDir, '.devswarm', 'config.toml'));
  return {
    platform: asset || `${process.platform}/${process.arch} (unsupported)`,
    binary: bin,
    pinnedVersion: PIN.version,
    matchesPinnedDigest: pinned,
    registered,
    telemetryOff: !!(tele && /^\[telemetry\][^[]*enabled\s*=\s*false/m.test(tele)),
  };
}

module.exports = { PIN, WRITE_TOOLS, platformAsset, findBinary, install, telemetryOff, registerCommand, register, status, sha256File };

if (require.main === module) {
  const repoDir = u.projectDir();
  const cmd = process.argv[2] || 'status';
  const print = (o) => console.log(JSON.stringify(o, null, 2));
  if (cmd === 'status') print(status(repoDir));
  else if (cmd === 'install') { const r = install({ force: process.argv.includes('--force') }); print(r); process.exit(r.ok ? 0 : 1); }
  else if (cmd === 'register') { const r = register(repoDir); print(r); process.exit(r.ok ? 0 : 1); }
  else if (cmd === 'telemetry-off') print(telemetryOff(repoDir));
  else { console.error('usage: node devswarm.js status | install [--force] | register | telemetry-off'); process.exit(2); }
}
