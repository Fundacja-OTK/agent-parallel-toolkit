#!/usr/bin/env node
'use strict';
/**
 * One work package = one branch = one worktree. Shared heavy directories (node_modules, …) are linked, not reinstalled.
 *
 *   node scripts/worktree.js add <name> [--base <ref>]     create <worktree.dir>/<name> on branch <branchPrefix><name>
 *   node scripts/worktree.js remove <name> [--delete-branch]
 *   node scripts/worktree.js list                          name, branch, commits ahead of base, dirty flag
 *   node scripts/worktree.js prune [--yes]                 remove worktrees whose branch is merged into base (dry run without --yes)
 *
 * SAFETY: `git worktree remove --force` (and rm -rf on some platforms / older tools) follows directory junctions on Windows
 * and deletes the *target* — i.e. the main repo's node_modules. `remove` therefore unlinks every link / junction inside the
 * worktree first (without following it), then removes the worktree, then checks the link targets still exist.
 * Names in `worktree.neverLink` (default: .cache) are refused: caches with browsers / binaries are the most expensive to lose.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');

const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; }
}

/** Removes a symlink / junction without touching its target. */
function unlinkDir(p) {
  try { fs.unlinkSync(p); } catch (e) { fs.rmdirSync(p); }   // rmdir on a junction removes only the junction
}

/** All links inside dir (depth-limited, never descending into a link). */
function findLinks(dir, depth = 4) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (isLink(p)) out.push(p);
    else if (e.isDirectory() && depth > 0) out.push(...findLinks(p, depth - 1));
  }
  return out;
}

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

function removeWorktree(root, wt, { deleteBranch = false, branch } = {}) {
  const links = findLinks(wt);
  const targets = links.map(l => { try { return fs.realpathSync(l); } catch (e) { return null; } }).filter(Boolean);
  links.forEach(unlinkDir);
  const r = git(root, 'worktree', 'remove', '--force', wt);
  if (r.status !== 0) return { ok: false, error: (r.stderr || '').trim().split('\n')[0], links: links.length };
  const lost = targets.filter(t => !fs.existsSync(t));
  if (deleteBranch && branch) git(root, 'branch', '-D', branch);
  return { ok: lost.length === 0, links: links.length, lost };
}

function worktrees(root) {
  const out = [];
  let cur = null;
  for (const l of git(root, 'worktree', 'list', '--porcelain').stdout.split('\n')) {
    if (l.startsWith('worktree ')) { cur = { path: path.resolve(l.slice(9).trim()) }; out.push(cur); }
    else if (cur && l.startsWith('branch ')) cur.branch = l.slice(7).trim().replace(/^refs\/heads\//, '');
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
    if (!name) { console.error('usage: worktree.js remove <name> [--delete-branch]'); return 2; }
    const wt = path.join(wtDir, name);
    const res = removeWorktree(root, wt, { deleteBranch: argv.includes('--delete-branch'), branch: W.branchPrefix + name });
    if (res.error) { console.error(`remove failed: ${res.error}`); return 1; }
    console.log(`removed ${name} (${res.links} links unlinked first)${res.lost.length ? `; WARNING missing after removal: ${res.lost.join(', ')}` : ''}`);
    return res.ok ? 0 : 1;
  }
  if (cmd === 'list' || cmd === 'prune') {
    const rows = worktrees(root);
    if (!rows.length) { console.log('no extra worktrees'); return 0; }
    let removed = 0;
    for (const w of rows) {
      const ahead = w.branch ? Number(git(root, 'rev-list', '--count', `${base}..${w.branch}`).stdout.trim() || 0) : '?';
      const dirty = fs.existsSync(w.path) && git(w.path, 'status', '--porcelain').stdout.trim() ? ' dirty' : '';
      const merged = w.branch && ahead === 0 && !dirty;
      if (cmd === 'list') console.log(`${path.basename(w.path)}  ${w.branch || '(detached)'}  +${ahead}${dirty}`);
      else if (merged) {
        if (argv.includes('--yes')) { const res = removeWorktree(root, w.path, { deleteBranch: true, branch: w.branch }); if (res.ok) removed++; console.log(`${res.ok ? 'removed' : 'FAILED'} ${path.basename(w.path)}`); }
        else console.log(`would remove ${path.basename(w.path)} (${w.branch} merged into ${base})`);
      }
    }
    if (cmd === 'prune') console.log(argv.includes('--yes') ? `pruned ${removed}` : 'dry run — add --yes to remove');
    return 0;
  }
  console.error('usage: worktree.js add|remove|list|prune …');
  return 2;
}

if (require.main === module) process.exit(main());
module.exports = { findLinks, linkShared, removeWorktree, unlinkDir };
