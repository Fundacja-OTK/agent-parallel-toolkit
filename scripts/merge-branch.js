#!/usr/bin/env node
'use strict';
/**
 * Merge a work branch into the current branch with terse output. Never pushes.
 *   node scripts/merge-branch.js <branch> [suites…]
 * Conflict  → prints only file names and conflict hunks (≤ 40 lines per file, lines cut at 200 chars), exit 2.
 *             The merge stays open: resolve and `git commit`, or `git merge --abort`.
 * Success   → reverts EOL-only diffs, runs config "merge.after" steps (regenerate derived files; each may commit
 *             listed paths), then check.js with "merge.tests" + the given suites (one line per suite).
 * Exit 1    → dirty tree, unknown branch, failed step or failed tests.
 *
 * Config ("merge" in agent-toolkit.json):
 *   "after": [{ "cmd": ["node", "scripts/code-map.js"], "commit": ["docs/MAP.md"], "message": "docs: regenerate map after merge" }]
 *   "tests": ["quick"]
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');
const { revertEolOnly } = require('./revert-eol');
const { cut } = require('./lib/parse');

const MAX_HUNK_LINES = 40;

function conflictReport(root, files) {
  const out = [];
  for (const f of files) {
    out.push(`== ${f}`);
    let txt;
    try { txt = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { out.push('(deleted on one side)'); continue; }
    const hunk = [];
    let inside = false;
    for (const l of txt.split(/\r?\n/)) {
      if (/^<{7}( |$)/.test(l)) inside = true;
      if (inside) hunk.push(cut(l));
      if (/^>{7}( |$)/.test(l)) inside = false;
    }
    out.push(...hunk.slice(0, MAX_HUNK_LINES));
    if (hunk.length > MAX_HUNK_LINES) out.push(`… (+${hunk.length - MAX_HUNK_LINES} lines)`);
  }
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  let cfg;
  try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); return 2; }
  const [branch, ...suites] = positional(argv, ['--config']);
  if (!branch) { console.error('usage: merge-branch.js <branch> [suites…]'); return 2; }
  const root = cfg.root;
  const run = (cmd, args, o = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...o });
  const git = (...a) => run('git', a);

  if (git('rev-parse', '--verify', '--quiet', branch + '^{commit}').status !== 0) { console.error(`no such branch or commit: ${branch}`); return 1; }
  if (git('status', '--porcelain', '--untracked-files=no').stdout.trim()) { console.error('working tree has uncommitted changes — commit or stash first'); return 1; }
  const cur = git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();

  const m = git('merge', '--no-edit', branch);
  if (m.status !== 0) {
    const files = git('diff', '--name-only', '--diff-filter=U').stdout.split('\n').map(s => s.trim()).filter(Boolean);
    if (!files.length) { console.error(cut((m.stderr || m.stdout || 'merge failed').trim().split('\n').slice(0, 5).join(' | '))); return 1; }
    console.log(`CONFLICT merging ${branch} → ${cur}: ${files.length} files`);
    conflictReport(root, files).forEach(l => console.log(l));
    console.log('Resolve and `git commit`, or `git merge --abort`.');
    return 2;
  }
  console.log(`merged ${branch} → ${cur}${/up to date/i.test(m.stdout) ? ' (already up to date)' : ''}`);

  let bad = false;
  if (cfg.merge.revertEolOnly) {
    const r = revertEolOnly(root);
    if (r.reverted.length) console.log(`eol: reverted ${r.reverted.length} line-ending-only diffs`);
  }
  for (const step of cfg.merge.after) {
    const cmd = step.cmd.map((c, i) => (i === 0 && c === 'node' ? process.execPath : c));
    const s = run(cmd[0], cmd.slice(1));
    const label = step.name || step.cmd.join(' ');
    if (s.status !== 0) { console.log(`${label}: FAIL`); bad = true; continue; }
    if (step.commit && step.commit.length && run('git', ['diff', '--quiet', '--', ...step.commit]).status !== 0) {
      run('git', ['commit', '-q', '-m', step.message || `chore: regenerate after merging ${branch}`, '--', ...step.commit]);
      console.log(`${label}: regenerated and committed`);
    } else console.log(`${label}: ok`);
  }

  const tests = [...cfg.merge.tests, ...suites];
  if (tests.length) {
    const t = run(process.execPath, [path.join(__dirname, 'check.js'), ...tests, ...(cfg.file ? ['--config', cfg.file] : [])], { env: { ...process.env, AGENT_TOOLKIT_PRIORITY: '1' } });   // the merger unblocks everyone: first in the queue
    (t.stdout + t.stderr).split('\n').filter(l => l.trim()).slice(0, 20).forEach(l => console.log(cut(l)));
    if (t.status !== 0) bad = true;
  }
  return bad ? 1 : 0;
}

if (require.main === module) process.exit(main());
module.exports = { conflictReport };
