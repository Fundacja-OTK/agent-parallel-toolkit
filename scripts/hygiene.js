#!/usr/bin/env node
'use strict';
/**
 * Housekeeping for a machine shared by many agents: a short report, NO changes unless --apply.
 *   node scripts/hygiene.js [wt] [tmp] [--apply] [--hours <n>]      (no names = both)
 *
 *   wt   worktrees: removable = merged into the base branch (HEAD is its ancestor), clean, not locked, untouched for > --hours (default 3),
 *        neither the main nor the current one. --apply (only with an explicit `wt`) first unlinks every link / junction inside
 *        (never follows it), checks the main repo's node_modules still exists, then runs `git worktree remove` WITHOUT --force.
 *        Missing directories are pruned. Branches are never deleted.
 *   tmp  OS temp dir: leftovers of test runs older than --hours. Matches `agent-toolkit-run-*` (per-run dirs of check.js of dead processes)
 *        plus any prefixes listed in agent-toolkit.json -> "hygiene": { "tmpPrefixes": ["myproj-", "puppeteer_dev_"] }.
 *        The queue's own state (`*-queue`, `agent-toolkit-memo`) is never touched.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const HOURS = Math.max(0.5, Number(argValue(argv, '--hours')) || 3);
const words = positional(argv, ['--hours', '--config']);
const bad = words.filter(w => !['wt', 'tmp'].includes(w));
if (bad.length) { console.error('unknown: ' + bad.join(' ') + ' (available: wt tmp)'); process.exit(2); }
const want = new Set(words.length ? words : ['wt', 'tmp']);
let cfg;
try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); process.exit(2); }

const cut = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const git = (a, cwd = cfg.root) => spawnSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; } };
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
const cutoff = Date.now() - HOURS * 3600 * 1000;

function unlink(p) { try { fs.unlinkSync(p); } catch (e) { try { fs.rmdirSync(p); } catch (e2) { /* still there */ } } }   // rmdir on a junction removes only the junction

/** Links / junctions directly under a worktree root or one level below (node_modules, .cache, packages' node_modules). */
function linksIn(dir) {
  const out = [];
  const scan = (d, depth) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (isLink(p)) out.push(p); else if (e.isDirectory() && depth < 1) scan(p, depth + 1);
    }
  };
  scan(dir, 0);
  return out;
}

function doWt() {
  const base = cfg.worktree.base || 'main';
  const blocks = git(['worktree', 'list', '--porcelain']).stdout.split(/\r?\n\r?\n/).filter(Boolean);
  const list = blocks.map(b => { const o = {}; for (const l of b.split(/\r?\n/)) { const [k, ...v] = l.split(' '); o[k] = v.join(' ') || true; } return o; });
  const mainPath = path.resolve(list[0].worktree), here = path.resolve(git(['rev-parse', '--show-toplevel']).stdout.trim());
  const res = { remove: [], missing: 0, keep: {} };
  const keep = why => { res.keep[why] = (res.keep[why] || 0) + 1; };
  for (const w of list.slice(1)) {
    const p = path.resolve(w.worktree);
    if (p === here || p === mainPath) { keep('current'); continue; }
    if (w.prunable || !fs.existsSync(p)) { res.missing++; continue; }
    if (w.locked) { keep('locked'); continue; }
    if (git(['merge-base', '--is-ancestor', w.HEAD, base]).status !== 0) { keep('not merged'); continue; }
    if (git(['status', '--porcelain'], p).stdout.trim()) { keep('dirty'); continue; }
    const gitdir = path.resolve(p, git(['rev-parse', '--git-dir'], p).stdout.trim());
    const last = Math.max(Number(git(['log', '-1', '--format=%ct'], p).stdout.trim()) * 1000 || 0, mtime(path.join(p, '.git')), mtime(path.join(gitdir, 'index')), mtime(path.join(gitdir, 'HEAD')));
    if (last > cutoff) { keep('recent'); continue; }
    res.remove.push({ p, name: path.basename(p) });
  }
  const mainNm = path.join(mainPath, 'node_modules');
  const kept = Object.entries(res.keep).map(([k, v]) => `${k} ${v}`).join(', ');
  console.log(`worktrees: ${list.length - 1}; removable ${res.remove.length} (merged into ${base}, clean, idle > ${HOURS} h)${res.missing ? `, missing dirs ${res.missing}` : ''}; kept: ${kept || '-'}`);
  if (res.remove.length) console.log('  ' + cut(res.remove.map(x => x.name).join(' '), 300));
  if (!apply) return;
  if (!words.includes('wt')) { console.log('  (removing worktrees needs an explicit: hygiene.js wt --apply)'); return; }
  const hadNm = fs.existsSync(mainNm);
  let ok = 0; const fail = [];
  for (const w of res.remove) {
    for (const l of linksIn(w.p)) { unlink(l); if (isLink(l)) fail.push(`${w.name} (link ${path.basename(l)})`); }
    if (fail.some(f => f.startsWith(w.name + ' '))) continue;
    if (hadNm && !fs.existsSync(mainNm)) { console.log('STOP: main repo node_modules vanished - aborted'); process.exit(1); }
    if (git(['worktree', 'remove', w.p]).status === 0) ok++; else fail.push(w.name);
    if (hadNm && !fs.existsSync(mainNm)) { console.log('STOP: main repo node_modules vanished - aborted'); process.exit(1); }
  }
  if (res.missing) git(['worktree', 'prune']);
  console.log(`  removed ${ok}${fail.length ? `, failed ${fail.length}: ${cut(fail.join(' '), 200)}` : ''}${res.missing ? `; pruned ${res.missing}` : ''}`);
}

function doTmp() {
  const T = os.tmpdir();
  const prefixes = ['agent-toolkit-run-', ...(cfg.hygiene.tmpPrefixes)];
  let names = []; try { names = fs.readdirSync(T); } catch (e) { console.log('tmp: no access'); return; }
  const cand = [];
  for (const n of names) {
    if (!prefixes.some(p => n.startsWith(p)) || /-queue$|^agent-toolkit-memo$/.test(n)) continue;
    const m = /^agent-toolkit-run-(\d+)-/.exec(n); if (m && alive(Number(m[1]))) continue;   // a live run owns it
    if (mtime(path.join(T, n)) < cutoff) cand.push(n);
  }
  console.log(`tmp: ${names.length} entries, test leftovers older than ${HOURS} h: ${cand.length}${apply ? '' : ' (--apply removes)'}`);
  if (!apply) return;
  let ok = 0, fail = 0;
  for (const n of cand) { try { fs.rmSync(path.join(T, n), { recursive: true, force: true }); ok++; } catch (e) { fail++; } }
  console.log(`  removed ${ok}${fail ? `, locked ${fail}` : ''}`);
}

if (want.has('wt')) doWt();
if (want.has('tmp')) doTmp();
