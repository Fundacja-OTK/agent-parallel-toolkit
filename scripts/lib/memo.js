'use strict';
// Remembers passed suites, so `check.js changed` does not repeat a long suite after an unrelated edit. Off unless configured.
// A skipped test that should have run is worse than a slow one, therefore:
//   • only suites listed in config "memo.suites" and only in plain `changed` mode — never for named suites, `full` or in CI;
//     do not list the suites that gate a deployment;
//   • the fingerprint is the WHOLE tree (code, shared files, mocks, runner, docs, git-ignored config, installed dependencies, environment).
//     The only exception are paths you declare harmless per suite: { "e2e": ["^tests/unit/"] }. Path rules from "changed" are NOT
//     used here: they pick suites for a diff, they do not know what a suite depends on;
//   • recorded only if the tree did not change while the suite was running; a failure deletes the record.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const sha = b => crypto.createHash('sha1').update(b).digest('hex');
/** Variables that differ between shells without affecting tests. Everything else counts (stored as a hash only). */
const ENV_NOISE = /^(_|PWD|OLDPWD|SHLVL|COLUMNS|LINES|WINDOWID|TERM.*|AGENT_TOOLKIT_.*)$/i;

function changedPaths(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k]);
}

function open(root, { suites = {}, skipIgnored = ['node_modules', '.cache'], maxAgeHours = 24 } = {}, { dir = path.join(os.tmpdir(), 'agent-toolkit-memo'), now = Date.now, env = process.env } = {}) {
  if (!Object.keys(suites).length) return null;
  const file = path.join(dir, sha(path.resolve(root)).slice(0, 16) + '.json');
  const git = (...a) => spawnSync('git', ['--no-optional-locks', ...a], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  /** { path: content id } of the working tree plus environment; null = cannot tell (no memo then). */
  function snapshot() {
    const index = git('ls-files', '-s', '-z'), status = git('status', '--porcelain=v1', '-z', '-uall', '--no-renames');
    const ignored = git('ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z');
    if (index.status !== 0 || status.status !== 0 || ignored.status !== 0) return null;
    const snap = {};
    for (const rec of index.stdout.split('\0')) { const tab = rec.indexOf('\t'); if (tab > 0) snap[rec.slice(tab + 1)] = rec.slice(0, tab).split(' ')[1]; }
    for (const rec of status.stdout.split('\0')) {
      if (rec.length < 4) continue;
      const p = rec.slice(3), abs = path.join(root, p);
      try { snap[p] = fs.statSync(abs).isFile() ? 'w' + sha(fs.readFileSync(abs)) : 'dir'; } catch (e) { delete snap[p]; }
    }
    // git-ignored files (local config, build output): size + mtime only, the content may be secret
    const add = rel => {
      if (rel.split('/').some(part => skipIgnored.includes(part))) return;
      let s; try { s = fs.lstatSync(path.join(root, rel)); } catch (e) { return; }
      if (s.isDirectory()) fs.readdirSync(path.join(root, rel)).forEach(n => add(rel + '/' + n)); else snap[rel] = `i${s.size}-${s.mtimeMs}`;
    };
    try { ignored.stdout.split('\0').filter(Boolean).forEach(p => add(p.replace(/\/$/, ''))); } catch (e) { return null; }
    let deps = ''; try { deps = sha(fs.readFileSync(path.join(root, 'node_modules/.package-lock.json'))); } catch (e) { /* no npm dependencies */ }
    snap['\0env'] = sha(JSON.stringify([process.version, new Date(now()).toDateString(), deps, Object.keys(env).filter(k => !ENV_NOISE.test(k)).sort().map(k => [k, env[k]])]));
    return snap;
  }

  // Read from disk on every operation: a parallel run in the same checkout may have recorded a failure.
  const load = () => { try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) return o; } catch (e) { /* none */ } return {}; };
  function save(st) {
    try { fs.mkdirSync(dir, { recursive: true }); const tmp = `${file}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify(st)); fs.renameSync(tmp, file); }
    catch (e) { try { fs.rmSync(file, { force: true }); } catch (e2) { /* ok */ } }   // a failed write must not leave an old pass behind
  }
  const allowed = (words, suite) => words.length > 0 && words.every(w => w === 'changed') && Object.hasOwn(suites, suite);
  function forget(suite) { const st = load(); if (st[suite]) { delete st[suite]; save(st); } }
  return {
    allowed, snapshot, forget,
    /** → { pass, at } when nothing that may matter changed since the suite passed, else null. */
    reusable(suite, snap) {
      const p = load()[suite], harmless = suites[suite].map(r => new RegExp(r));
      if (!p || now() - p.at > maxAgeHours * 3600e3) return null;
      return changedPaths(p.snap, snap).every(f => f !== '\0env' && harmless.some(re => re.test(f))) ? { pass: p.pass, at: p.at } : null;
    },
    /** `before` = snapshot from the start of the run. */
    record(suite, before, { pass }) {
      const after = snapshot();
      if (!after || changedPaths(before, after).length) { forget(suite); return; }
      const st = load(); st[suite] = { at: now(), pass, snap: after }; save(st);
    },
  };
}

module.exports = { open, changedPaths };
