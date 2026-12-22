'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { selectSuites } = require('../scripts/lib/changed');
const { parseOutput } = require('../scripts/lib/parse');
const { createQueue, poolSize } = require('../scripts/lib/queue');
const { validate } = require('../scripts/lib/config');
const { tmpDir } = require('./helpers');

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
  assert.equal(a.acquire('cpu'), 0);
  const b = createQueue({ dir, pools: { cpu: 1 }, maxWaitMinutes: 0, env: {} });
  let waited = false;
  b.acquire('cpu', () => { waited = true; });   // maxWaitMinutes 0 → gives up at once and runs anyway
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
