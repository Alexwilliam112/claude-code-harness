#!/usr/bin/env node
/**
 * PreToolUse(Bash) hook — guardrails on shell commands:
 *  1. Block foreground dev servers (they hang the session; logs unreadable).
 *  2. Block force-push to the default branch.
 * Exit 2 blocks the call and shows stderr to Claude.
 */
'use strict';

const u = require('../lib/utils');
const { loadProfile } = require('../lib/detect');

const DEV_SERVER_PATTERNS = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start)\b/,
  /\bnext\s+dev\b/, /\bnuxt\s+dev\b/,
  // vite/vitest only in command position, so `cat vite.config.ts` or a commit message naming
  // vite still pass. Bare `vitest` is
  // watch mode; `vitest run` exits.
  /(^|[;&|]\s*|\b(exec|npx|dlx|pnpm)\s+)vite(?![\w.-])(?!\s+build)/,
  /(^|[;&|]\s*|\b(exec|npx|dlx|pnpm)\s+)vitest(?![\w.-])(?!\s+run)/,
  /\brails\s+s(erver)?\b/, /\bphp\s+artisan\s+serve\b/,
  /manage\.py\s+runserver/, /\buvicorn\b.*--reload/, /\bflask\s+run\b/,
  /\bgo\s+run\b.*\bmain\.go/,
];

function isBackgrounded(input, cmd) {
  if (input.run_in_background === true) return true;
  return /\b(tmux|nohup|screen)\b/.test(cmd) || /&\s*$/.test(cmd);
}

function main() {
  const payload = u.readStdinJson();
  const input = payload.tool_input || {};
  const cmd = input.command || '';
  if (!cmd) process.exit(0);

  // 1. dev server guard
  let devCmd = null;
  try { devCmd = loadProfile({}).commands.dev; } catch { /* ignore */ }
  const isDevServer = DEV_SERVER_PATTERNS.some((re) => re.test(cmd)) ||
    (devCmd && cmd.trim().startsWith(devCmd));
  if (isDevServer && !isBackgrounded(input, cmd)) {
    u.log('[harness] BLOCKED: dev server must not run in the foreground — it hangs the session.');
    u.log('[harness] Re-run with run_in_background: true (preferred), or in tmux, so logs stay accessible.');
    process.exit(2);
  }

  // 2. force-push guard
  if (/git\s+push\b.*(--force\b|-f\b)/.test(cmd) && !/--force-with-lease/.test(cmd)) {
    const branch = u.defaultBranch();
    const target = new RegExp(`\\b(origin\\s+)?(${branch}|master|main)\\b`);
    const onDefault = target.test(cmd) ||
      (u.run('git branch --show-current').output === branch && !/\s(origin\s+)?\S+:\S+/.test(cmd));
    if (onDefault) {
      u.log(`[harness] BLOCKED: force-push to the default branch (${branch}). Use --force-with-lease on a feature branch, or ask the user.`);
      process.exit(2);
    }
  }

  process.exit(0);
}

try { main(); } catch (e) { u.log('[harness/pre-bash] ' + e.message); process.exit(0); }
