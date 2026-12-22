'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1', AGENT_TOOLKIT_NOQUEUE: '1',
};

function tmpDir(prefix = 'apt-') { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); }

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeFiles(dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
}

/** New git repo with the given files committed on main. */
function makeRepo(files = {}) {
  const dir = tmpDir();
  git(dir, 'init', '-q');
  git(dir, 'config', 'core.autocrlf', 'false');
  writeFiles(dir, { 'README.md': '# x\n', ...files });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function runScript(name, args, cwd, env = {}) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, name), ...args], { cwd, encoding: 'utf8', env: { ...GIT_ENV, ...env } });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

module.exports = { tmpDir, git, makeRepo, writeFiles, runScript, GIT_ENV };
