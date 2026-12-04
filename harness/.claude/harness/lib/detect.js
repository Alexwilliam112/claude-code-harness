#!/usr/bin/env node
/**
 * Project detection layer.
 *
 * Resolves a "project profile": languages, package managers, frameworks and —
 * most importantly — canonical commands (build/test/lint/format/typecheck/dev/e2e)
 * for whatever stack the repo uses. Every hook, command and agent consumes this
 * profile instead of hardcoding a toolchain.
 *
 * Priority per value: env var > .claude/profile-overrides.json > project
 * manifests/lockfiles > tool config files > Makefile/justfile targets.
 *
 * CLI:
 *   node detect.js            human-readable summary (generates/uses cache)
 *   node detect.js --json     print profile JSON
 *   node detect.js --refresh  ignore cache, re-detect
 *
 * Cache: .claude/project-profile.json (invalidated when manifest contents
 * change). Committed to git — the fingerprint hashes file contents, not
 * mtimes, so a fresh clone that matches the committed manifests reuses the
 * committed profile instead of rewriting it.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const u = require('./utils');

const SCHEMA_VERSION = 1;

const MANIFEST_FILES = [
  'package.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'package-lock.json',
  'tsconfig.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile', 'uv.lock', 'poetry.lock',
  'go.mod', 'Cargo.toml', 'composer.json', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'mix.exs', 'Makefile', 'justfile', 'Justfile',
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'Dockerfile',
  '.claude/profile-overrides.json', '.claude/package-manager.json',
];

function fingerprint(dir) {
  return MANIFEST_FILES.map((f) => {
    try {
      const digest = crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, f))).digest('hex');
      return `${f}:${digest.slice(0, 12)}`;
    } catch { return null; }
  }).filter(Boolean).join('|');
}

// ---------- JS/TS ----------

function detectJsPackageManager(dir, pkg) {
  if (process.env.CLAUDE_PACKAGE_MANAGER) return { name: process.env.CLAUDE_PACKAGE_MANAGER, source: 'env' };
  const proj = u.readJson(path.join(dir, '.claude', 'package-manager.json'));
  if (proj && proj.packageManager) return { name: proj.packageManager, source: 'project-config' };
  if (pkg && pkg.packageManager) return { name: String(pkg.packageManager).split('@')[0], source: 'package.json' };
  const locks = [['pnpm-lock.yaml', 'pnpm'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']];
  for (const [file, pm] of locks) if (u.exists(path.join(dir, file))) return { name: pm, source: 'lockfile' };
  const global = u.readJson(path.join(os.homedir(), '.claude', 'package-manager.json'));
  if (global && global.packageManager) return { name: global.packageManager, source: 'global-config' };
  // No lockfile and no declaration: npm, which ships with node. Picking whichever
  // manager happens to be installed on this machine is an assumption, and it made
  // the sprint runner create a pnpm-lock.yaml in an npm project (live POC).
  return { name: 'npm', source: 'default (no lockfile)' };
}

function hasDep(pkg, name) {
  return Boolean(
    (pkg.dependencies && pkg.dependencies[name]) ||
    (pkg.devDependencies && pkg.devDependencies[name]) ||
    (pkg.peerDependencies && pkg.peerDependencies[name])
  );
}

function detectJs(dir, p) {
  const pkg = u.readJson(path.join(dir, 'package.json'));
  if (!pkg) return;
  const { name: pm, source } = detectJsPackageManager(dir, pkg);
  const exec = { npm: 'npx', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx' }[pm] || 'npx';
  const runScript = (s) => (pm === 'npm' ? `npm run ${s}` : pm === 'yarn' ? `yarn ${s}` : `${pm} run ${s}`);
  const s = pkg.scripts || {};

  p.languages.push('javascript');
  const isTs = u.exists(path.join(dir, 'tsconfig.json')) || hasDep(pkg, 'typescript');
  if (isTs) p.languages.push('typescript');
  p.packageManagers.js = pm;
  p.notes.push(`js package manager: ${pm} (${source})`);

  const c = p.commands;
  if (s.build) c.build = c.build || runScript('build');
  if (s.test) c.test = c.test || (pm === 'npm' ? 'npm test' : runScript('test'));
  if (s['test:coverage']) c.testCoverage = runScript('test:coverage');
  else if (s.coverage) c.testCoverage = runScript('coverage');
  if (s.lint) c.lint = c.lint || runScript('lint');
  if (s.format) c.format = c.format || runScript('format');
  if (hasDep(pkg, 'prettier')) c.formatFile = c.formatFile || `${exec} prettier --write {file}`;
  else if (hasDep(pkg, '@biomejs/biome')) c.formatFile = c.formatFile || `${exec} biome format --write {file}`;
  if (s.typecheck) c.typecheck = c.typecheck || runScript('typecheck');
  else if (isTs && u.exists(path.join(dir, 'tsconfig.json'))) c.typecheck = c.typecheck || `${exec} tsc --noEmit`;
  if (s.dev) c.dev = c.dev || runScript('dev');
  else if (s.start && !c.dev) c.dev = runScript('start');
  if (s['test:e2e']) c.e2e = runScript('test:e2e');
  else if (s.e2e) c.e2e = runScript('e2e');
  else if (hasDep(pkg, '@playwright/test')) c.e2e = `${exec} playwright test`;
  else if (hasDep(pkg, 'cypress')) c.e2e = `${exec} cypress run`;

  const fwMap = [
    ['next', 'nextjs'], ['nuxt', 'nuxt'], ['@remix-run/react', 'remix'], ['astro', 'astro'],
    ['react', 'react'], ['vue', 'vue'], ['svelte', 'svelte'], ['@angular/core', 'angular'],
    ['express', 'express'], ['fastify', 'fastify'], ['@nestjs/core', 'nestjs'], ['hono', 'hono'],
    ['vite', 'vite'], ['electron', 'electron'],
  ];
  for (const [dep, fw] of fwMap) if (hasDep(pkg, dep)) p.frameworks.push(fw);

  if (pkg.workspaces || u.exists(path.join(dir, 'pnpm-workspace.yaml')) ||
      u.exists(path.join(dir, 'turbo.json')) || u.exists(path.join(dir, 'nx.json'))) {
    p.monorepo = true;
  }
  if (hasDep(pkg, 'prisma') || u.exists(path.join(dir, 'prisma'))) p.migrations = p.migrations || 'prisma';
  if (hasDep(pkg, 'drizzle-kit')) p.migrations = p.migrations || 'drizzle';
  if (hasDep(pkg, 'knex')) p.migrations = p.migrations || 'knex';
}

// ---------- Python ----------

function detectPython(dir, p) {
  const pyproject = u.readFile(path.join(dir, 'pyproject.toml'));
  const hasReq = u.exists(path.join(dir, 'requirements.txt')) || u.exists(path.join(dir, 'setup.py'));
  const hasPipfile = u.exists(path.join(dir, 'Pipfile'));
  if (!pyproject && !hasReq && !hasPipfile) return;

  p.languages.push('python');
  let tool = 'pip', prefix = '';
  if (u.exists(path.join(dir, 'uv.lock'))) { tool = 'uv'; prefix = 'uv run '; }
  else if (u.exists(path.join(dir, 'poetry.lock')) || (pyproject && pyproject.includes('[tool.poetry]'))) { tool = 'poetry'; prefix = 'poetry run '; }
  else if (hasPipfile) { tool = 'pipenv'; prefix = 'pipenv run '; }
  p.packageManagers.python = tool;

  const text = pyproject || '';
  const c = p.commands;
  const hasPytest = text.includes('pytest') || u.exists(path.join(dir, 'pytest.ini')) ||
    u.exists(path.join(dir, 'tests')) || u.exists(path.join(dir, 'test'));
  if (hasPytest) {
    c.test = c.test || `${prefix}pytest`;
    c.testCoverage = c.testCoverage || `${prefix}pytest --cov`;
  }
  if (text.includes('[tool.ruff]') || text.includes('ruff') || u.exists(path.join(dir, 'ruff.toml'))) {
    c.lint = c.lint || `${prefix}ruff check .`;
    c.formatFile = c.formatFile || `${prefix}ruff format {file}`;
  } else if (text.includes('black')) {
    c.formatFile = c.formatFile || `${prefix}black {file}`;
  }
  if (text.includes('[tool.mypy]') || text.includes('mypy')) c.typecheck = c.typecheck || `${prefix}mypy .`;
  else if (text.includes('pyright') || u.exists(path.join(dir, 'pyrightconfig.json'))) c.typecheck = c.typecheck || 'pyright';

  if (u.exists(path.join(dir, 'manage.py'))) { p.frameworks.push('django'); c.dev = c.dev || `${prefix}python manage.py runserver`; p.migrations = p.migrations || 'django'; }
  if (text.includes('fastapi')) p.frameworks.push('fastapi');
  if (text.includes('flask')) p.frameworks.push('flask');
  if (u.exists(path.join(dir, 'alembic.ini'))) p.migrations = p.migrations || 'alembic';
}

// ---------- Go / Rust / PHP / Ruby / JVM ----------

function detectGo(dir, p) {
  if (!u.exists(path.join(dir, 'go.mod'))) return;
  p.languages.push('go');
  const c = p.commands;
  c.build = c.build || 'go build ./...';
  c.test = c.test || 'go test ./...';
  c.testCoverage = c.testCoverage || 'go test -cover ./...';
  c.typecheck = c.typecheck || 'go vet ./...';
  c.formatFile = c.formatFile || 'gofmt -w {file}';
  if (u.exists(path.join(dir, '.golangci.yml')) || u.exists(path.join(dir, '.golangci.yaml'))) c.lint = c.lint || 'golangci-lint run';
  if (u.exists(path.join(dir, 'go.work'))) p.monorepo = true;
}

function detectRust(dir, p) {
  if (!u.exists(path.join(dir, 'Cargo.toml'))) return;
  p.languages.push('rust');
  const c = p.commands;
  c.build = c.build || 'cargo build';
  c.test = c.test || 'cargo test';
  c.typecheck = c.typecheck || 'cargo check';
  c.lint = c.lint || 'cargo clippy --all-targets -- -D warnings';
  c.formatFile = c.formatFile || 'rustfmt {file}';
  const cargo = u.readFile(path.join(dir, 'Cargo.toml')) || '';
  if (cargo.includes('[workspace]')) p.monorepo = true;
}

function detectPhp(dir, p) {
  const composer = u.readJson(path.join(dir, 'composer.json'));
  if (!composer) return;
  p.languages.push('php');
  p.packageManagers.php = 'composer';
  const c = p.commands;
  const scripts = composer.scripts || {};
  if (scripts.test) c.test = c.test || 'composer test';
  else if (u.exists(path.join(dir, 'vendor/bin/phpunit')) || (composer['require-dev'] && composer['require-dev']['phpunit/phpunit'])) c.test = c.test || 'vendor/bin/phpunit';
  else if (composer['require-dev'] && composer['require-dev']['pestphp/pest']) c.test = c.test || 'vendor/bin/pest';
  if (composer['require-dev'] && composer['require-dev']['laravel/pint']) c.formatFile = c.formatFile || 'vendor/bin/pint {file}';
  if (composer['require-dev'] && composer['require-dev']['phpstan/phpstan']) c.lint = c.lint || 'vendor/bin/phpstan analyse';
  if (composer.require && composer.require['laravel/framework']) {
    p.frameworks.push('laravel');
    c.dev = c.dev || 'php artisan serve';
    p.migrations = p.migrations || 'laravel';
  }
}

function detectRuby(dir, p) {
  const gemfile = u.readFile(path.join(dir, 'Gemfile'));
  if (!gemfile) return;
  p.languages.push('ruby');
  p.packageManagers.ruby = 'bundler';
  const c = p.commands;
  if (gemfile.includes('rspec')) c.test = c.test || 'bundle exec rspec';
  if (gemfile.includes('rubocop')) { c.lint = c.lint || 'bundle exec rubocop'; c.formatFile = c.formatFile || 'bundle exec rubocop -a {file}'; }
  if (gemfile.includes('rails')) {
    p.frameworks.push('rails');
    c.test = c.test || 'bin/rails test';
    c.dev = c.dev || 'bin/rails server';
    p.migrations = p.migrations || 'rails';
  }
}

function detectJvm(dir, p) {
  if (u.exists(path.join(dir, 'pom.xml'))) {
    p.languages.push('java');
    p.packageManagers.jvm = 'maven';
    p.commands.build = p.commands.build || 'mvn -q compile';
    p.commands.test = p.commands.test || 'mvn -q test';
  } else if (u.exists(path.join(dir, 'build.gradle')) || u.exists(path.join(dir, 'build.gradle.kts'))) {
    p.languages.push('java-kotlin');
    p.packageManagers.jvm = 'gradle';
    const g = u.exists(path.join(dir, 'gradlew')) ? './gradlew' : 'gradle';
    p.commands.build = p.commands.build || `${g} build -x test`;
    p.commands.test = p.commands.test || `${g} test`;
  }
}

// ---------- Makefile / justfile fallback ----------

function detectTaskRunners(dir, p) {
  const fillFromTargets = (targets, runner) => {
    const alias = {
      build: 'build', test: 'test', lint: 'lint', check: 'typecheck',
      fmt: 'format', format: 'format', dev: 'dev', run: 'dev', e2e: 'e2e', coverage: 'testCoverage',
    };
    for (const t of targets) {
      const key = alias[t];
      if (key && !p.commands[key]) p.commands[key] = `${runner} ${t}`;
    }
  };
  const mk = u.readFile(path.join(dir, 'Makefile'));
  if (mk) {
    const targets = [...mk.matchAll(/^([A-Za-z0-9_-]+):/gm)].map((m) => m[1]);
    fillFromTargets(targets, 'make');
    if (targets.length) p.notes.push(`Makefile targets: ${targets.slice(0, 12).join(', ')}`);
  }
  const just = u.readFile(path.join(dir, 'justfile')) || u.readFile(path.join(dir, 'Justfile'));
  if (just) {
    const targets = [...just.matchAll(/^([A-Za-z0-9_-]+)(\s+[^:]*)?:/gm)].map((m) => m[1]);
    fillFromTargets(targets, 'just');
  }
}

// ---------- Docker ----------

function detectDocker(dir, p) {
  for (const f of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
    if (u.exists(path.join(dir, f))) { p.docker.composeFile = f; break; }
  }
  p.docker.dockerfile = u.exists(path.join(dir, 'Dockerfile'));
}

// ---------- main ----------

function detectProfile(dir) {
  dir = dir || u.projectDir();
  const p = {
    schema_version: SCHEMA_VERSION,
    detected_at: new Date().toISOString(),
    root: dir,
    languages: [],
    packageManagers: {},
    frameworks: [],
    monorepo: false,
    docker: {},
    migrations: null,
    commands: {},
    notes: [],
  };

  detectJs(dir, p);
  detectPython(dir, p);
  detectGo(dir, p);
  detectRust(dir, p);
  detectPhp(dir, p);
  detectRuby(dir, p);
  detectJvm(dir, p);
  detectTaskRunners(dir, p);
  detectDocker(dir, p);

  p.languages = [...new Set(p.languages)];
  p.frameworks = [...new Set(p.frameworks)];
  p.primary = p.languages[0] || 'unknown';

  // user overrides win over everything detected
  const overrides = u.readJson(path.join(dir, '.claude', 'profile-overrides.json'));
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (k === 'commands' && v && typeof v === 'object') Object.assign(p.commands, v);
      else p[k] = v;
    }
    p.notes.push('profile-overrides.json applied');
  }
  return p;
}

const CACHE_REL = path.join('.claude', 'project-profile.json');

function loadProfile(opts = {}) {
  const dir = opts.dir || u.projectDir();
  const cachePath = path.join(dir, CACHE_REL);
  const fp = fingerprint(dir);
  if (!opts.refresh) {
    const cached = u.readJson(cachePath);
    if (cached && cached.fingerprint === fp && cached.profile &&
        cached.profile.schema_version === SCHEMA_VERSION) {
      return cached.profile;
    }
  }
  const profile = detectProfile(dir);
  try { u.writeJson(cachePath, { fingerprint: fp, profile }); } catch { /* read-only fs: fine */ }
  return profile;
}

function summarize(p) {
  const lines = [];
  lines.push(`languages: ${p.languages.join(', ') || 'none detected'}${p.monorepo ? ' (monorepo)' : ''}`);
  if (Object.keys(p.packageManagers).length) {
    lines.push(`package managers: ${Object.entries(p.packageManagers).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
  if (p.frameworks.length) lines.push(`frameworks: ${p.frameworks.join(', ')}`);
  if (p.docker.composeFile) lines.push(`docker compose: ${p.docker.composeFile}`);
  if (p.migrations) lines.push(`migrations: ${p.migrations}`);
  const cmds = Object.entries(p.commands);
  if (cmds.length) {
    lines.push('commands:');
    for (const [k, v] of cmds) lines.push(`  ${k}: ${v}`);
  } else {
    lines.push('commands: none detected — set .claude/profile-overrides.json');
  }
  return lines.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const profile = loadProfile({ refresh: args.includes('--refresh') });
  if (args.includes('--json')) console.log(JSON.stringify(profile, null, 2));
  else console.log(summarize(profile));
}

module.exports = { detectProfile, loadProfile, summarize, fingerprint };
