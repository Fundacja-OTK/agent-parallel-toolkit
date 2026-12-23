#!/usr/bin/env node
'use strict';
/**
 * Housekeeping for a machine shared by many agents: a short report, NO changes unless --apply.
 *   node scripts/hygiene.js [wt] [tmp] [--hours <n>]             report (no names = both)
 *   node scripts/hygiene.js <wt|tmp> … --apply [--hours <n>]     clean — only the sections you name
 *
 *   wt   finished worktrees, same rules as `worktree.js prune`: only direct children of worktree.dir, merged, nothing uncommitted,
 *        no git-ignored files that would be lost, nothing modified for --hours (at least worktree.minIdleHours). Branches stay.
 *   tmp  per-run temp dirs of check.js (`agent-toolkit-run-<pid>-<n>`) whose process is dead, plus names starting with
 *        "hygiene.tmpPrefixes" — only if EVERYTHING inside is older than --hours. List only prefixes your own tests create:
 *        generic names (puppeteer_dev_*, scoped_dir*) belong to any browser on the machine.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, argValue, positional } = require('./lib/config');
const { scan, judge, removeWorktree, unlinkDir, worktrees } = require('./worktree');
const { isAlive } = require('./lib/queue');

const cut = (s, n = 300) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function doWt(cfg, apply, hours) {
  const W = cfg.worktree, rules = { wtDir: path.resolve(cfg.root, W.dir), base: W.base, reproducible: [...W.reproducible, ...W.links], idleHours: Math.max(W.minIdleHours, hours) };
  const all = worktrees(cfg.root), keep = {}, remove = [];
  for (const w of all) {
    const why = fs.existsSync(w.path) ? (judge(cfg.root, w, rules).why || '').replace(/^\d+ |[:].*|( link) .*/g, '$1') : 'directory missing';
    if (why) keep[why] = (keep[why] || 0) + 1; else remove.push(w);
  }
  console.log(`worktrees: ${all.length}; removable ${remove.length} (merged into ${W.base}, clean, idle > ${rules.idleHours} h); kept: ${Object.entries(keep).map(([k, v]) => `${k} ${v}`).join(', ') || '-'}`);
  if (remove.length) console.log('  ' + cut(remove.map(w => path.basename(w.path)).join(' ')));
  if (!apply) return 0;
  let ok = 0; const fail = [];
  for (const w of remove) {
    const r = removeWorktree(cfg.root, w, rules);   // judged again right before removal
    if (r.ok) ok++; else fail.push(`${path.basename(w.path)}: ${r.error || 'link target vanished'}`);
    if (r.lost && r.lost.length) { console.log('STOP: a link target vanished — aborted: ' + cut(r.lost.join(' '))); return 1; }
  }
  console.log(`  removed ${ok}${fail.length ? `, kept ${fail.length}: ${cut(fail.join('; '))}` : ''}`);
  return fail.length ? 1 : 0;
}

function doTmp(cfg, apply, hours) {
  const T = os.tmpdir(), cutoff = Date.now() - hours * 3600e3, until = apply ? Infinity : Date.now() + 15e3;
  let old = 0, ok = 0, fail = 0, partial = false;
  const names = fs.readdirSync(T);
  for (const n of names) {
    const run = /^agent-toolkit-run-(\d+)-\d+$/.exec(n);
    if (!run && !cfg.hygiene.tmpPrefixes.some(p => p && n.startsWith(p))) continue;
    if (/-queue$|^agent-toolkit-memo$/.test(n) || (run && isAlive(Number(run[1])))) continue;
    if (Date.now() > until) { partial = true; break; }
    try {
      const p = path.join(T, n); if (!fs.lstatSync(p).isDirectory()) continue;
      const s = scan(p); if (s.newest > cutoff) continue;
      old++; if (!apply) continue;
      s.links.forEach(unlinkDir);
      fs.rmSync(p, { recursive: true, force: true }); ok++;
    } catch (e) { fail++; }
  }
  console.log(`tmp: ${names.length} entries, test leftovers older than ${hours} h: ${partial ? 'at least ' : ''}${old}${apply ? `; removed ${ok}${fail ? `, locked ${fail}` : ''}` : ' (tmp --apply removes)'}`);
  return 0;
}

function main(argv) {
  const words = positional(argv, ['--hours', '--config']);
  const unknown = [...words.filter(w => !['wt', 'tmp'].includes(w)), ...argv.filter(a => a.startsWith('--') && !['--apply', '--hours', '--config'].includes(a))];
  if (unknown.length) { console.error('unknown: ' + unknown.join(' ') + ' (available: wt tmp --apply --hours <n> --config <file>)'); return 2; }
  const apply = argv.includes('--apply'), hours = Math.max(0.5, Number(argValue(argv, '--hours')) || 3);
  if (apply && !words.length) { console.error('--apply needs a section: wt or tmp'); return 2; }
  let cfg;
  try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); return 2; }
  let rc = 0;
  if (!words.length || words.includes('wt')) rc = doWt(cfg, apply, hours) || rc;
  if (!words.length || words.includes('tmp')) rc = doTmp(cfg, apply, hours) || rc;
  return rc;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
