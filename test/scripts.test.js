'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeRepo, writeFiles, git, runScript, tmpDir } = require('./helpers');

const CONFIG = {
  suites: {
    good: { runs: [{ cmd: ['node', 'ok.js'], kind: 'pass-fail' }] },
    bad: { runs: [{ cmd: ['node', 'bad.js'], kind: 'pass-fail' }] },
  },
  modes: { quick: ['good'], full: ['good', 'bad'] },
  changed: { rules: [{ match: '\\.md$', suites: null }, { match: '^src/', suites: ['bad'] }], always: ['good'], unmatched: ['good'] },
  map: { out: 'docs/MAP.md', sections: [{ title: 'Src', dirs: ['src'], include: '\\.js$' }], extract: [{ title: 'Routes', dirs: ['src'], pattern: "route\\('([^']+)'" }] },
};
const FILES = {
  'agent-toolkit.json': CONFIG,
  'ok.js': "console.log('PASS one'); console.log('PASS two');\n",
  'bad.js': "console.log('PASS one'); console.log('FAIL two: expected 1, got 2'); process.exit(1);\n",
  'src/app.js': "route('/a');\nroute('/b');\n",
};

test('check.js: one line per suite, failure details, exit codes', () => {
  const repo = makeRepo(FILES);
  let r = runScript('check.js', [], repo);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /^good 2\/2 ok/m);
  r = runScript('check.js', ['full'], repo);
  assert.equal(r.status, 1);
  assert.match(r.out, /^bad 1\/2 FAIL/m);
  assert.match(r.out, /FAIL two: expected 1, got 2/);
  assert.ok(r.out.split('\n').filter(Boolean).length <= 4, 'output must stay terse:\n' + r.out);
  assert.equal(runScript('check.js', ['nope'], repo).status, 2);
});

test('check.js changed: docs-only diff runs nothing, src diff runs mapped suites', () => {
  const repo = makeRepo(FILES);
  writeFiles(repo, { 'notes.md': 'x' });
  let r = runScript('check.js', ['changed', '--base', 'HEAD'], repo);
  assert.equal(r.status, 0); assert.match(r.out, /nothing to test/);
  writeFiles(repo, { 'src/new.js': '1' });
  r = runScript('check.js', ['changed', '--base', 'HEAD'], repo);
  assert.match(r.out, /→ good bad/);
});

test('merge-branch.js: clean merge runs tests; conflict prints only hunks', () => {
  const repo = makeRepo(FILES);
  git(repo, 'checkout', '-q', '-b', 'feat/a');
  writeFiles(repo, { 'src/a.js': 'a\n' });
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'a');
  git(repo, 'checkout', '-q', 'main');
  let r = runScript('merge-branch.js', ['feat/a', 'good'], repo);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /merged feat\/a → main/); assert.match(r.out, /good 2\/2 ok/);

  git(repo, 'checkout', '-q', '-b', 'feat/b');
  writeFiles(repo, { 'src/a.js': 'from b\n' }); git(repo, 'commit', '-q', '-am', 'b');
  git(repo, 'checkout', '-q', 'main');
  writeFiles(repo, { 'src/a.js': 'from main\n' }); git(repo, 'commit', '-q', '-am', 'm');
  r = runScript('merge-branch.js', ['feat/b'], repo);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /CONFLICT .* 1 files/); assert.match(r.out, /^<<<<<<< /m); assert.match(r.out, /from b/);
  git(repo, 'merge', '--abort');
});

test('worktree.js: add links shared dirs; remove keeps the link target alive', () => {
  const repo = makeRepo({ ...FILES, '.gitignore': '.wt/\nnode_modules/\n.cache/\n', 'agent-toolkit.json': { ...CONFIG, worktree: { dir: '.wt', links: ['node_modules', '.cache'] } } });
  writeFiles(repo, { 'node_modules/pkg/index.js': 'module.exports = 1;\n', '.cache/browser/bin': 'x' });
  let r = runScript('worktree.js', ['add', 'x'], repo);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /skip link \.cache/);
  const wt = path.join(repo, '.wt', 'x');
  assert.ok(fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(wt, '.cache')));
  r = runScript('worktree.js', ['list'], repo);
  assert.match(r.out, /x {2}feat\/x {2}\+0/);
  r = runScript('worktree.js', ['remove', 'x', '--delete-branch'], repo);
  assert.equal(r.status, 0, r.out);
  assert.ok(fs.existsSync(path.join(repo, 'node_modules', 'pkg', 'index.js')), 'main repo node_modules must survive');
  assert.ok(!fs.existsSync(wt));
});

test('revert-eol.js: reverts line-ending-only changes, keeps real ones', () => {
  const repo = makeRepo({ 'a.txt': 'one\ntwo\n', 'b.txt': 'one\n' });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\r\ntwo\r\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'changed\n');
  const r = runScript('revert-eol.js', [], repo);
  assert.match(r.out, /^1 of 2/, r.out);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\ntwo\n');
  assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'changed\n');
});

test('code-map.js: writes sections and extracts, --check detects drift', () => {
  const repo = makeRepo(FILES);
  assert.equal(runScript('code-map.js', ['--check'], repo).status, 1);
  assert.equal(runScript('code-map.js', [], repo).status, 0);
  const map = fs.readFileSync(path.join(repo, 'docs', 'MAP.md'), 'utf8');
  assert.match(map, /`src\/app\.js` \(2\)/); assert.match(map, /`\/b` → `src\/app\.js:2`/); assert.match(map, /`good`/);
  assert.equal(runScript('code-map.js', ['--check'], repo).status, 0);
  writeFiles(repo, { 'src/more.js': "route('/c');\n" });
  assert.equal(runScript('code-map.js', ['--check'], repo).status, 1);
});

test('this repo: its own map is up to date', () => {
  const r = runScript('code-map.js', ['--check'], path.join(__dirname, '..'));
  assert.equal(r.status, 0, r.out);
});

test('no secrets or private markers in the toolkit itself', () => {
  const root = path.join(__dirname, '..');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.name === '.git' || e.name === 'node_modules') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const bad = new RegExp(['-----BEGIN [A-Z ]*PRIVATE KEY', 'gh[pousr]_[A-Za-z0-9]{20,}', 'sk-[A-Za-z0-9]{20,}', 'AKIA[0-9A-Z]{16}', 'xox[bp]-'].join('|'));
  const hits = walk(root).filter(f => bad.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(root, f));
  assert.deepEqual(hits, []);
});

test('check.js: memo skips only in changed, --fresh runs again; default is off', () => {
  const on = makeRepo({ ...FILES, 'agent-toolkit.json': { ...CONFIG, memo: { suites: { good: [] } } } }), env = { CI: '' };
  writeFiles(on, { 'x.txt': '1' });
  const run = (...a) => runScript('check.js', a, on, env).out;
  run('changed', '--base', 'HEAD');
  assert.match(run('changed', '--base', 'HEAD'), /good 2\/2 ok \(passed .* ago/);
  assert.match(run('changed', '--base', 'HEAD', '--fresh'), /good 2\/2 ok \(\d+s\)/);
  assert.match(run('good'), /good 2\/2 ok \(\d+s\)/);
  writeFiles(on, { 'x.txt': '2' });
  assert.match(run('changed', '--base', 'HEAD'), /good 2\/2 ok \(\d+s\)/);
});

test('check.js --no-browser: no browser-pool run, one line with what was skipped; nothing left = exit 3', () => {
  const cpu = { cmd: ['node', 'ok.js'], kind: 'pass-fail', pool: 'cpu' }, browser = { ...cpu, pool: 'browser' };
  const repo = makeRepo({ ...FILES, 'agent-toolkit.json': { suites: { unit: { runs: [cpu] }, mixed: { runs: [cpu, browser] }, e2e: { runs: [browser] } }, modes: { full: ['unit', 'mixed', 'e2e'] } } });
  let r = runScript('check.js', ['full', '--no-browser'], repo);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^unit 2\/2 ok/m); assert.match(r.out, /^mixed 2\/2 ok/m); assert.doesNotMatch(r.out, /^e2e/m);
  assert.equal(r.out.trim().split('\n').pop(), 'skipped (--no-browser): mixed (partly) e2e');
  r = runScript('check.js', ['e2e', '--no-browser'], repo);
  assert.equal(r.status, 3, r.out);
});

test('check.js: no free slot in time → NOT RUN, exit 3', () => {
  const dir = tmpDir(), repo = makeRepo({ ...FILES, 'agent-toolkit.json': { ...CONFIG, queue: { dir, pools: { browser: 1 }, adaptive: false, maxWaitMinutes: 0.001 } } });
  writeFiles(dir, { 'slots/browser-0/pid': String(process.pid) });
  const r = runScript('check.js', ['full'], repo, { AGENT_TOOLKIT_NOQUEUE: '' });
  assert.equal(r.status, 3, r.out); assert.match(r.out, /NOT RUN: good bad — no free test slot/); assert.doesNotMatch(r.out, /2\/2/);
});

/** Makes a tree look untouched for two days (never through links). */
function age(p) {
  const st = fs.lstatSync(p); if (st.isSymbolicLink()) return;
  if (st.isDirectory()) fs.readdirSync(p).forEach(n => age(path.join(p, n)));
  const d = new Date(Date.now() - 48 * 3600e3); fs.utimesSync(p, d, d);
}

test('worktree.js prune: removes only finished worktrees inside worktree.dir, keeps everything doubtful', () => {
  const repo = makeRepo({ ...FILES, '.gitignore': 'node_modules/\nlocal.json\n', 'agent-toolkit.json': { ...CONFIG, worktree: { dir: 'wt', links: ['node_modules'] } } });
  writeFiles(repo, { 'node_modules/pkg/index.js': '1' });
  const names = ['done', 'edited', 'untracked', 'ignored', 'hidden', 'ahead', 'merging', 'locked', 'recent', 'broken'], at = n => path.join(repo, 'wt', n);
  for (const n of names) { git(repo, 'worktree', 'add', '-q', '-b', 'feat/' + n, at(n)); fs.symlinkSync(path.join(repo, 'node_modules'), path.join(at(n), 'node_modules'), 'junction'); }
  git(repo, 'worktree', 'add', '-q', '-b', 'release', path.join(repo, 'other', 'release'));
  const gitDir = n => git(at(n), 'rev-parse', '--absolute-git-dir');
  writeFiles(at('edited'), { 'ok.js': 'x' }); writeFiles(at('untracked'), { 'new.js': 'x' }); writeFiles(at('ignored'), { 'local.json': '{}' });
  git(at('hidden'), 'update-index', '--assume-unchanged', 'ok.js'); writeFiles(at('hidden'), { 'ok.js': 'x' });
  writeFiles(at('ahead'), { 'c.js': '1' }); git(at('ahead'), 'add', 'c.js'); git(at('ahead'), 'commit', '-q', '-m', 'c');
  writeFiles(gitDir('merging'), { MERGE_HEAD: git(repo, 'rev-parse', 'HEAD') + '\n' });
  git(repo, 'worktree', 'lock', at('locked'));
  writeFiles(gitDir('broken'), { index: 'garbage' });   // git status fails: must not be read as "clean"
  names.forEach(n => { age(gitDir(n)); if (n !== 'recent') age(at(n)); }); age(path.join(repo, 'other'));
  const report = runScript('hygiene.js', ['wt'], repo).out;   // same rules, report only
  assert.match(report, /removable 1 .*\n {2}done\n/); assert.ok(fs.existsSync(at('done')), 'report changes nothing');
  const r = runScript('worktree.js', ['prune', '--yes'], repo);
  assert.ok(!fs.existsSync(at('done')), r.out);
  for (const p of [...names.slice(1).map(at), path.join(repo, 'other', 'release')]) assert.ok(fs.existsSync(path.join(p, 'ok.js')), p + '\n' + r.out);
  assert.ok(fs.existsSync(path.join(at('ignored'), 'node_modules/pkg/index.js')), 'links of kept worktrees stay');
  assert.ok(fs.existsSync(path.join(repo, 'node_modules/pkg/index.js')));
});

test('worktree.js remove: refuses to lose work unless --discard; unmerged branch survives; no path tricks', () => {
  const repo = makeRepo({ ...FILES, 'agent-toolkit.json': { ...CONFIG, worktree: { dir: 'wt' } } }), wt = path.join(repo, 'wt', 'x');
  runScript('worktree.js', ['add', 'x'], repo);
  writeFiles(wt, { 'draft.js': '1' });
  let r = runScript('worktree.js', ['remove', 'x'], repo);
  assert.equal(r.status, 1); assert.match(r.out, /kept x: 1 uncommitted files/);
  git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'c');
  assert.match(runScript('worktree.js', ['remove', 'x', '--delete-branch'], repo).out, /not merged into main/);
  assert.equal(runScript('worktree.js', ['remove', '..'], repo).status, 2);
  r = runScript('worktree.js', ['remove', 'x', '--discard'], repo);
  assert.equal(r.status, 0, r.out); assert.ok(!fs.existsSync(wt));
  assert.ok(git(repo, 'branch', '--list', 'feat/x'), 'commits stay reachable');
});

test('hygiene.js: tmp removes only old run dirs of dead processes; --apply needs a section', () => {
  const repo = makeRepo(FILES), tmp = tmpDir(), env = { TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  const dirs = ['agent-toolkit-run-999999999-1', `agent-toolkit-run-${process.pid}-1`, 'scoped_dir1_2', 'puppeteer_dev_chrome_profile-a', 'agent-toolkit-run-999999998-1'];
  for (const d of dirs) { writeFiles(tmp, { [d + '/sub/x']: '1' }); age(path.join(tmp, d)); }
  fs.writeFileSync(path.join(tmp, dirs[4], 'sub', 'x'), 'still written');
  assert.equal(runScript('hygiene.js', ['--apply'], repo, env).status, 2);
  assert.equal(runScript('hygiene.js', ['tmp', '--aply'], repo, env).status, 2);
  assert.match(runScript('hygiene.js', [], repo, env).out, /older than 3 h: 1 /);
  runScript('hygiene.js', ['tmp', '--apply'], repo, env);
  assert.deepEqual(dirs.filter(d => fs.existsSync(path.join(tmp, d))), dirs.slice(1));
});
