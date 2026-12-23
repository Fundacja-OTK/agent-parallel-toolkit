'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { selectSuites } = require('../scripts/lib/changed');
const { parseOutput } = require('../scripts/lib/parse');
const { createQueue, poolSize, goesBefore, QueueGaveUp } = require('../scripts/lib/queue');
const { validate } = require('../scripts/lib/config');
const memoLib = require('../scripts/lib/memo');
const { tmpDir, makeRepo, writeFiles } = require('./helpers');

const ORDER = ['unit', 'integ', 'e2e', 'flows'];
const CHANGED = {
  always: ['unit'], unmatched: ['unit', 'integ'],
  rules: [{ match: '^docs/|\\.md$', suites: null }, { match: '^src/server/', suites: ['integ'] }, { match: '^tests/unit/', suites: [] }],
  extra: [{ match: '^src/(server|ui)/', suites: ['flows'] }],
};

test('changed: docs only → nothing to run', () => {
  assert.deepEqual(selectSuites(['docs/a.md', 'README.md'], CHANGED, ORDER), []);
});
test('changed: first rule wins, extra rules add, always added, order kept', () => {
  assert.deepEqual(selectSuites(['src/server/x.js'], CHANGED, ORDER), ['unit', 'integ', 'flows']);
  assert.deepEqual(selectSuites(['tests/unit/a.test.js'], CHANGED, ORDER), ['unit']);
});
test('changed: unknown path is conservative, backslashes normalised', () => {
  assert.deepEqual(selectSuites(['weird\\file.txt'], CHANGED, ORDER), ['unit', 'integ']);
});

test('parse: node:test spec output with a failure and a todo', () => {
  const out = ['✔ ok one', '✖ broken thing (2ms)', 'ℹ pass 5', 'ℹ fail 1', 'ℹ todo 2', '', '✖ failing tests:', '', 'test at test/a.test.js:3:1',
    '✖ broken thing (2ms)', '  AssertionError: expected 1 to equal 2', 'test at test/a.test.js:9:1', '✖ known bug # TODO fix later', '  Error: nope'].join('\n');
  const r = parseOutput('node-test', out, 1);
  assert.equal(r.pass, 5); assert.equal(r.fail, 1); assert.equal(r.todo, 2);
  assert.ok(r.details.some(d => d.includes('broken thing')));
  assert.ok(!r.details.some(d => d.includes('known bug')));
});
test('parse: TAP output', () => {
  const out = 'not ok 2 - bad\n  ---\n  error: \'boom\'\n  ...\nok 3 - later # TODO\n# pass 3\n# fail 1\n';
  const r = parseOutput('node-test', out, 1);
  assert.equal(r.fail, 1); assert.ok(r.details[0].includes('bad'));
});
test('parse: PASS/FAIL lines and exit-code kind', () => {
  const r = parseOutput('pass-fail', 'PASS a\nFAIL b: wrong\nPASS c\n', 1);
  assert.deepEqual([r.pass, r.fail], [2, 1]);
  assert.equal(parseOutput('exit-code', '', 0).pass, 1);
  assert.equal(parseOutput('exit-code', 'Error: x', 3).fail, 1);
});

test('queue: pool size spec', () => {
  assert.equal(poolSize(2), 2); assert.equal(poolSize('cpus/4', 16), 4); assert.equal(poolSize('cpus/4', 2), 1); assert.equal(poolSize('junk'), 1);
});
test('queue: slot is exclusive while the owner lives', () => {
  const dir = tmpDir();
  const a = createQueue({ dir, pools: { cpu: 1 }, maxWaitMinutes: 0, env: {} });
  a.acquire('cpu');
  const b = createQueue({ dir, pools: { cpu: 1 }, maxWaitMinutes: 0, env: {} });
  let waited = false;
  assert.throws(() => b.acquire('cpu', () => { waited = true; }), QueueGaveUp);   // never runs without a slot
  assert.ok(waited, 'second run should have waited');
  assert.equal(a.status().length, 1);
  a.release();
  assert.equal(a.status().length, 0);
});
test('queue: slot of a dead process is reclaimed', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'slots', 'cpu-0'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'slots', 'cpu-0', 'pid'), '999999');
  const q = createQueue({ dir, pools: { cpu: 1 }, maxWaitMinutes: 0, env: {}, alive: () => false });
  let waited = false;
  q.acquire('cpu', () => { waited = true; });
  assert.equal(waited, false);
  q.release();
});
test('queue: AGENT_TOOLKIT_NOQUEUE=1 disables it', () => {
  const q = createQueue({ dir: tmpDir(), env: { AGENT_TOOLKIT_NOQUEUE: '1' } });
  assert.equal(q.disabled, true); assert.equal(q.acquire('cpu'), 0);
});
test('queue: durations → median estimate', () => {
  const q = createQueue({ dir: tmpDir(), env: {} });
  [10, 30, 20].forEach(s => q.recordDuration('unit', s));
  assert.equal(q.estimate('unit'), 20);
  assert.equal(q.estimate('none'), null);
});

test('config: validation catches typos', () => {
  assert.throws(() => validate({ suites: { unit: { runs: [] } } }), /non-empty/);
  assert.throws(() => validate({ suites: { unit: { runs: [{ cmd: ['node'] }] } }, modes: { quick: ['unti'] } }), /unknown suite/);
  assert.throws(() => validate({ suites: { u: { runs: [{ cmd: ['x'] }] } }, changed: { rules: [{ match: '(', suites: [] }] } }), /bad regex/);
});

test('queue: adaptive size adds a slot only with idle CPU and free memory', () => {
  const { adaptiveSize, idleShare } = require('../scripts/lib/queue');
  const GB = 2 ** 30;
  assert.equal(adaptiveSize(1, { idle: 0.9, freeMem: 8 * GB }), 2);
  assert.equal(adaptiveSize(1, { idle: 0.2, freeMem: 8 * GB }), 1);
  assert.equal(adaptiveSize(1, { idle: 0.9, freeMem: 1 * GB }), 1);
  assert.equal(adaptiveSize(1, { idle: null, freeMem: 8 * GB }), 1);
  assert.equal(adaptiveSize(6, { idle: 0.9, freeMem: 8 * GB }), 8);
  assert.equal(idleShare({ idle: 0, tot: 0 }, { idle: 50, tot: 100 }), 0.5);
  assert.equal(idleShare({ idle: 1, tot: 1 }, { idle: 1, tot: 1 }), null);
});

test('queue: priority first, then request time, then pid', () => {
  const t = [{ pid: 1, since: 10 }, { pid: 2, since: 5 }, { pid: 3, since: 20, prio: 1 }, { pid: 4, since: 5 }];
  assert.deepEqual(t.sort((a, b) => (goesBefore(a, b) ? -1 : 1)).map(x => x.pid), [3, 2, 4, 1]);
});
test('queue: a newcomer leaves a free slot to an earlier waiter; a priority run does not', () => {
  const dir = tmpDir(), o = { dir, pools: { cpu: 1 }, adaptive: false, pollMs: 5, maxWaitMinutes: 0.002, alive: () => true };
  fs.mkdirSync(path.join(dir, 'waiting'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'waiting', '111.json'), JSON.stringify({ pid: 111, pool: 'cpu', prio: 0, since: 1, key: 'x', run: 1 }));
  assert.throws(() => createQueue({ ...o, pid: 222, env: {} }).acquire('cpu'), /no free test slot/);
  const p = createQueue({ ...o, pid: 333, env: { AGENT_TOOLKIT_PRIORITY: '1' } });
  p.acquire('cpu'); p.release();   // does not throw = got the slot
  assert.deepEqual(p.tickets().map(t => t.pid), [111], 'own tickets are removed');
});
test('queue: a newer run from the same checkout replaces a waiting one, never one that already started or has priority', () => {
  const dir = tmpDir(), o = { dir, pools: { cpu: 1, browser: 1 }, adaptive: false, pollMs: 5, maxWaitMinutes: 0.002, alive: () => true, key: 'repo' };
  const newer = () => { fs.mkdirSync(path.join(dir, 'waiting'), { recursive: true }); fs.writeFileSync(path.join(dir, 'waiting', '999.json'), JSON.stringify({ pid: 999, pool: 'cpu', prio: 0, since: Date.now() + 1e6, key: 'repo', run: Date.now() + 1e6 })); };
  const old = createQueue({ ...o, pid: 1, env: {} }), begun = createQueue({ ...o, pid: 2, env: {} }), merger = createQueue({ ...o, pid: 3, env: { AGENT_TOOLKIT_PRIORITY: '1' } });
  begun.acquire('cpu'); begun.release(); newer();
  assert.throws(() => old.acquire('cpu'), /replaced by a newer run/);
  begun.acquire('browser'); begun.release();
  merger.acquire('cpu'); merger.release();
});

test('memo: only listed suites in plain changed mode', () => {
  assert.equal(memoLib.open('/repo', {}), null, 'off by default');
  const m = memoLib.open('/repo', { suites: { e2e: [] } });
  assert.equal(m.allowed(['changed'], 'e2e'), true);
  for (const [w, s] of [[['changed'], 'security'], [['e2e'], 'e2e'], [['full'], 'e2e'], [['changed', 'full'], 'e2e'], [[], 'e2e']]) assert.equal(m.allowed(w, s), false, w + ' ' + s);
});
test('memo: any change counts except declared harmless paths; edits during the run, failures and parallel failures leave no record', () => {
  const root = makeRepo({ 'src/shared.js': '1', 'tests/unit/a.test.js': '1', '.gitignore': 'local.json\n' }), dir = tmpDir(), env = { A: '1' };
  const open = (e = env, now = Date.now) => memoLib.open(root, { suites: { e2e: ['^tests/unit/'] } }, { dir, env: e, now });
  const m = open(), pass = () => { m.record('e2e', m.snapshot(), { pass: 2 }); assert.equal(m.reusable('e2e', m.snapshot()).pass, 2); };
  pass();
  writeFiles(root, { 'tests/unit/a.test.js': '2' });
  assert.ok(m.reusable('e2e', m.snapshot()), 'declared harmless');
  for (const f of ['src/shared.js', 'tests/helpers/new-mock.js', 'local.json', 'README.md']) { pass(); writeFiles(root, { [f]: 'changed' }); assert.equal(m.reusable('e2e', m.snapshot()), null, f); }
  pass();
  assert.equal(open({ A: '2' }).reusable('e2e', open({ A: '2' }).snapshot()), null, 'environment');
  assert.equal(open(env, () => Date.now() + 25 * 3600e3).reusable('e2e', m.snapshot()), null, 'too old');
  const before = m.snapshot(); writeFiles(root, { 'src/shared.js': 'edited while running' }); m.record('e2e', before, { pass: 2 });
  assert.equal(m.reusable('e2e', m.snapshot()), null, 'the tested tree is not this tree');
  pass(); open().forget('e2e'); m.record('other', m.snapshot(), { pass: 1 });
  assert.equal(m.reusable('e2e', m.snapshot()), null, 'a failure recorded in parallel is not resurrected');
});
