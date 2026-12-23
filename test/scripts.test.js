'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeRepo, writeFiles, git, runScript } = require('./helpers');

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

test('check.js: pass memo skips an unchanged suite, --fresh runs it again', () => {
  const dir = makeRepo(FILES);
  const env = { AGENT_TOOLKIT_MEMO: '1', CI: '' };
  assert.match(runScript('check.js', ['good'], dir, env).out, /good 2\/2 ok \(\d+s\)/);
  const again = runScript('check.js', ['good'], dir, env).out;
  assert.match(again, /passed .* ago, tree unchanged/);
  assert.match(runScript('check.js', ['good', '--fresh'], dir, env).out, /good 2\/2 ok \(\d+s\)/);
});

test('hygiene.js: reports without changing anything', () => {
  const dir = makeRepo(FILES);
  const r = runScript('hygiene.js', ['wt', 'tmp'], dir);
  assert.equal(r.status, 0);
  assert.match(r.out, /worktrees: 0; removable 0/);
  assert.match(r.out, /tmp: \d+ entries/);
});
