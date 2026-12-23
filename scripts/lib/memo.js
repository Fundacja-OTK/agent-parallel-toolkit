'use strict';
// Pass memo: a suite that passed on a tree whose later changes do not concern it is not run again.
// A snapshot maps path -> content hash (index blob for clean files, file hash for modified / untracked ones).
// A suite recorded at snapshot P is skipped when
//   - `changed` mode: the paths that differ between P and now select no run of this suite (same rules as `changed`), or
//   - any other mode: the tree is identical to P.
// One memo file per checkout in the OS temp dir (never in the repo); entries expire after 24 h; a failing suite loses its entry.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const DIR = path.join(os.tmpdir(), 'agent-toolkit-memo');
const TTL = 24 * 3600 * 1000;
const sha = b => crypto.createHash('sha1').update(b).digest('hex');

/** { path: hash } of the working tree, or null without git. */
function snapshot(root) {
  const git = a => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ls = git(['ls-files', '-s', '-z']), st = git(['status', '--porcelain=v1', '-z', '-uall', '--no-renames']);
  if (ls.status !== 0 || st.status !== 0) return null;
  const snap = {};
  for (const rec of ls.stdout.split('\0')) { const tab = rec.indexOf('\t'); if (tab > 0) snap[rec.slice(tab + 1)] = rec.slice(0, tab).split(' ')[1]; }
  for (const rec of st.stdout.split('\0')) {
    if (rec.length < 4) continue;
    const p = rec.slice(3);
    try { const f = path.join(root, p); snap[p] = fs.statSync(f).isFile() ? 'w' + sha(fs.readFileSync(f)) : 'd'; } catch (e) { delete snap[p]; }
  }
  return snap;
}
const snapId = snap => sha(JSON.stringify(Object.keys(snap).sort().map(k => [k, snap[k]]))).slice(0, 16);
/** Paths whose content differs (including added / removed). */
function delta(a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) out.push(k);
  return out;
}

function open(root, dir = DIR, now = Date.now()) {
  const file = path.join(dir, sha(path.resolve(root).toLowerCase()).slice(0, 16) + '.json');
  let st = { snaps: {}, pass: {} };
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); if (o && o.snaps && o.pass) st = o; } catch (e) { /* missing / corrupt = empty */ }
  const save = () => {
    for (const [s, p] of Object.entries(st.pass)) if (now - p.at > TTL || !st.snaps[p.id]) delete st.pass[s];
    const used = new Set(Object.values(st.pass).map(p => p.id));
    for (const id of Object.keys(st.snaps)) if (!used.has(id)) delete st.snaps[id];
    try { fs.mkdirSync(dir, { recursive: true }); const tmp = file + '.' + process.pid; fs.writeFileSync(tmp, JSON.stringify(st)); fs.renameSync(tmp, file); } catch (e) { /* the memo is optional */ }
  };
  return {
    /**
     * -> the recorded entry {pass, total, todo, at, same} when the suite can be skipped, else null.
     * `select(paths)` -> Set of suites those changed paths would select (changed mode); without it only an identical tree counts.
     */
    reusable(suite, snap, env, select) {
      const p = st.pass[suite], old = p && st.snaps[p.id];
      if (!old || p.env !== env || now - p.at > TTL) return null;
      const d = delta(old, snap);
      if (!d.length) return { ...p, same: true };
      return select && !select(d).has(suite) ? { ...p, same: false } : null;
    },
    record(suite, snap, env, res) { const id = snapId(snap); st.snaps[id] = snap; st.pass[suite] = { id, env, at: now, ...res }; save(); },
    forget(suite) { if (st.pass[suite]) { delete st.pass[suite]; save(); } },
  };
}

module.exports = { snapshot, snapId, delta, open, DIR, TTL };
