#!/usr/bin/env node
'use strict';
/**
 * One work package = one branch = one worktree. Shared heavy directories (node_modules, …) are linked, not reinstalled.
 *
 *   node scripts/worktree.js add <name> [--base <ref>]     create <worktree.dir>/<name> on branch <branchPrefix><name>
 *   node scripts/worktree.js remove <name> [--delete-branch] [--discard]
 *   node scripts/worktree.js list                          name, branch, commits ahead of base, dirty flag
 *   node scripts/worktree.js prune [--yes]                 remove finished worktrees (dry run without --yes)
 *
 * SAFETY — cleanup is the most dangerous thing here, so any doubt means "keep":
 * - Only direct children of `worktree.dir` are ever touched. Other worktrees of the repo (a release checkout, …) are not ours.
 * - Kept: uncommitted or untracked files, files hidden from git status, git-ignored files other than `worktree.reproducible`
 *   (git removes those silently: local config, notes), unmerged commits, a merge / rebase in progress, locked, and for `prune`
 *   any file modified in the last `worktree.minIdleHours`. A failing git command also means "keep".
 * - `git worktree remove --force` (and some rm -rf) follows directory junctions on Windows and deletes the *target*, i.e. the main
 *   repo's node_modules. Links are therefore unlinked first (never followed) and `--force` is used only with an explicit `--discard`.
 * - Names in `worktree.neverLink` (default: .cache) are refused: caches with browsers / binaries are the most expensive to lose.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');

// GIT_DIR & co. (set inside hooks) would point at another repo; optional locks would refresh the index and look like activity.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX)$/.test(k)));
const git = (cwd, ...a) => spawnSync('git', ['--no-optional-locks', ...a], { cwd, encoding: 'utf8', env: gitEnv, maxBuffer: 64 * 1024 * 1024 });
const real = p => { const r = fs.realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const slashed = p => p.split(path.sep).join('/');

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; }
}

/** Removes a symlink / junction without touching its target. */
function unlinkDir(p) {
  try { fs.unlinkSync(p); } catch (e) { fs.rmdirSync(p); }   // rmdir on a junction removes only the junction
}

/** Links inside dir and the newest modification time; never descends into a link. Read errors throw. */
function scan(dir) {
  const links = [], queue = [dir];
  let newest = fs.lstatSync(dir).mtimeMs;
  while (queue.length) {
    const d = queue.pop();
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name), st = fs.lstatSync(p);
      if (st.isSymbolicLink()) { links.push(p); continue; }
      newest = Math.max(newest, st.mtimeMs);
      if (st.isDirectory()) queue.push(p);
    }
  }
  return { links, newest };
}
const findLinks = dir => scan(dir).links;

function linkShared(root, wt, links, neverLink) {
  const made = [];
  for (const rel of links) {
    if (neverLink.includes(rel) || neverLink.includes(path.basename(rel))) { console.log(`skip link ${rel}: listed in worktree.neverLink`); continue; }
    const target = path.join(root, rel), at = path.join(wt, rel);
    if (!fs.existsSync(target) || fs.existsSync(at)) continue;
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
    made.push(rel);
  }
  return made;
}

/**
 * May this worktree go? → { why } = keep it, or { links } = safe, unlink these first.
 * o: { wtDir, base, reproducible, merged: require merged commits, idleHours: require no recent change }
 */
function judge(root, w, { wtDir, base, reproducible = ['node_modules'], merged = true, idleHours = 0 }) {
  try {
    const wt = w.path, out = (...a) => { const r = git(wt, ...a); if (r.status !== 0) throw new Error(a[0]); return r.stdout; };
    if (fs.lstatSync(wt).isSymbolicLink() || path.dirname(real(wt)) !== real(wtDir)) return { why: 'outside worktree.dir' };
    if (real(process.cwd()) === real(wt) || real(process.cwd()).startsWith(real(wt) + path.sep)) return { why: 'current directory' };
    if (w.locked) return { why: 'locked' };
    if (real(out('rev-parse', '--show-toplevel').trim()) !== real(wt)) return { why: 'not a worktree' };
    if (merged && git(root, 'merge-base', '--is-ancestor', out('rev-parse', 'HEAD').trim(), base).status !== 0) return { why: `not merged into ${base}` };
    const gitDir = path.resolve(wt, out('rev-parse', '--git-dir').trim());
    if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'].some(f => fs.existsSync(path.join(gitDir, f)))) return { why: 'merge / rebase in progress' };
    const { links, newest } = scan(wt);
    if (idleHours && Math.max(newest, scan(gitDir).newest) > Date.now() - idleHours * 3600e3) return { why: `changed in the last ${idleHours} h` };
    const tracked = new Set(out('ls-files', '-z').split('\0'));
    const ours = links.filter(l => !tracked.has(slashed(path.relative(wt, l))));   // tracked symlinks are content: git handles them
    const isReproducible = rel => rel.replace(/\/$/, '').split('/').some((_, i, parts) => reproducible.some(r => r === parts[i] || r === parts.slice(0, i + 1).join('/')));
    const foreign = ours.find(l => !isReproducible(slashed(path.relative(wt, l))));
    if (foreign) return { why: `unknown link ${slashed(path.relative(wt, foreign))}` };
    const dirty = out('status', '--porcelain', '-z', '-uall', '--no-renames').split('\0').filter(r => r && !(r.startsWith('??') && isReproducible(r.slice(3))));
    if (dirty.length) return { why: `${dirty.length} uncommitted files` };
    if (out('ls-files', '-v').split('\n').some(l => l && !l.startsWith('H '))) return { why: 'files hidden from git status' };   // assume-unchanged / skip-worktree
    const ignored = out('ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z').split('\0').filter(f => f && !isReproducible(f));
    if (ignored.length) return { why: `git-ignored files would be lost: ${ignored.slice(0, 3).join(', ')}` };
    return { links: ours };
  } catch (e) { return { why: 'cannot verify' }; }
}

/** Removes a worktree judged safe right now; discard = the caller accepts losing uncommitted / ignored files (still only inside wtDir). */
function removeWorktree(root, w, { deleteBranch = false, discard = false, ...rules }) {
  const j = judge(root, w, rules);
  if (j.why && !(discard && !/^(outside|current|locked|not a worktree)/.test(j.why))) return { ok: false, error: j.why, links: 0 };
  const links = j.links || findLinks(w.path);
  const targets = links.map(l => { try { return [l, fs.realpathSync(l)]; } catch (e) { return [l, null]; } });
  links.forEach(unlinkDir);
  const r = git(root, 'worktree', 'remove', ...(discard ? ['--force'] : []), w.path);
  if (r.status !== 0) {
    // refused by git: the worktree stays usable
    if (fs.existsSync(path.join(w.path, '.git'))) for (const [l, t] of targets) if (t) try { fs.symlinkSync(t, l, process.platform === 'win32' ? 'junction' : null); } catch (e) { /* reported as failed */ }
    return { ok: false, error: (r.stderr || '').trim().split('\n')[0], links: links.length };
  }
  const lost = targets.filter(([, t]) => t && !fs.existsSync(t)).map(([, t]) => t).filter(t => !t.startsWith(path.resolve(w.path) + path.sep));
  // -d, not -D: git refuses to delete a branch with commits that exist nowhere else
  const branchKept = deleteBranch && w.branch ? git(root, 'branch', discard ? '-D' : '-d', w.branch).status !== 0 : false;
  return { ok: lost.length === 0, links: links.length, lost, branchKept };
}

function worktrees(root) {
  const out = [];
  let cur = null;
  for (const l of git(root, 'worktree', 'list', '--porcelain').stdout.split('\n')) {
    if (l.startsWith('worktree ')) { cur = { path: path.resolve(l.slice(9).trim()) }; out.push(cur); }
    else if (cur && l.startsWith('branch ')) cur.branch = l.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (cur && /^locked( |$)/.test(l.trim())) cur.locked = true;
  }
  return out.slice(1);   // first entry = main worktree
}

function main() {
  const argv = process.argv.slice(2);
  let cfg;
  try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); return 2; }
  const [cmd, name] = positional(argv, ['--base', '--config']);
  const { root } = cfg;
  const W = cfg.worktree;
  const wtDir = path.resolve(root, W.dir);
  const base = argValue(argv, '--base') || W.base;
  const rules = { wtDir, base, reproducible: [...W.reproducible, ...W.links] };

  if (cmd === 'add') {
    if (!name || !/^[\w.-]+$/.test(name)) { console.error('usage: worktree.js add <name> (letters, digits, . _ -)'); return 2; }
    const wt = path.join(wtDir, name), branch = W.branchPrefix + name;
    const r = git(root, 'worktree', 'add', '-b', branch, wt, base);
    if (r.status !== 0) { console.error((r.stderr || '').trim().split('\n').slice(-2).join(' ')); return 1; }
    const made = linkShared(root, wt, W.links, W.neverLink);
    console.log(`${wt} on ${branch} from ${base}${made.length ? `; linked ${made.join(', ')}` : ''}`);
    return 0;
  }
  if (cmd === 'remove') {
    if (!name || !/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) { console.error('usage: worktree.js remove <name> [--delete-branch] [--discard]'); return 2; }
    const w = worktrees(root).find(x => fs.existsSync(x.path) && path.resolve(x.path) === path.resolve(wtDir, name) || slashed(x.path).toLowerCase() === slashed(path.join(wtDir, name)).toLowerCase());
    if (!w) { console.error(`no such worktree: ${name}`); return 1; }
    const deleteBranch = argv.includes('--delete-branch');
    const res = removeWorktree(root, w, { ...rules, deleteBranch, discard: argv.includes('--discard'), merged: deleteBranch || !w.branch });   // the branch keeps the commits
    if (res.error) { console.error(`kept ${name}: ${res.error}${/^(outside|current|locked|not a)/.test(res.error) ? '' : ' (--discard removes it anyway)'}`); return 1; }
    console.log(`removed ${name} (${res.links} links unlinked first)${res.branchKept ? `; branch ${w.branch} kept (git: not fully merged)` : ''}${res.lost.length ? `; WARNING missing after removal: ${res.lost.join(', ')}` : ''}`);
    return res.ok ? 0 : 1;
  }
  if (cmd === 'list' || cmd === 'prune') {
    const rows = worktrees(root);
    if (!rows.length) { console.log('no extra worktrees'); return 0; }
    let removed = 0;
    for (const w of rows) {
      const ahead = w.branch ? Number(git(root, 'rev-list', '--count', `${base}..${w.branch}`).stdout.trim() || 0) : '?';
      const dirty = fs.existsSync(w.path) && git(w.path, 'status', '--porcelain').stdout.trim() ? ' dirty' : '';
      if (cmd === 'list') { console.log(`${path.basename(w.path)}  ${w.branch || '(detached)'}  +${ahead}${dirty}`); continue; }
      const prune = { ...rules, idleHours: W.minIdleHours };
      const why = judge(root, w, prune).why;
      if (why) console.log(`keep ${path.basename(w.path)}: ${why}`);
      else if (!argv.includes('--yes')) console.log(`would remove ${path.basename(w.path)} (${w.branch || 'detached'}, merged into ${base})`);
      else { const res = removeWorktree(root, w, { ...prune, deleteBranch: true }); if (res.ok) removed++; console.log(`${res.ok ? 'removed' : 'FAILED'} ${path.basename(w.path)}${res.error ? ': ' + res.error : ''}`); }
    }
    if (cmd === 'prune') console.log(argv.includes('--yes') ? `pruned ${removed}` : 'dry run — add --yes to remove');
    return 0;
  }
  console.error('usage: worktree.js add|remove|list|prune …');
  return 2;
}

if (require.main === module) process.exit(main());
module.exports = { scan, findLinks, linkShared, judge, removeWorktree, unlinkDir, worktrees };
