#!/usr/bin/env node
'use strict';
/**
 * Terse test runner for humans and AI agents: one line per suite, failures as names + a few lines.
 *
 *   node scripts/check.js                  default mode (config "default", usually quick)
 *   node scripts/check.js changed          suites picked from `git diff` against the merge-base (see "changed" in config)
 *   node scripts/check.js unit e2e         named suites; modes (quick, full, …) come from config "modes"
 *   node scripts/check.js --queue          who holds the machine-wide test slots right now
 *   node scripts/check.js --list           suites and modes
 * Flags: --base <ref> (for changed), --config <file>, --verbose (full log), --no-queue,
 *        --no-browser  skip every run in the "browser" pool; the last line lists what was skipped,
 *        --fresh       in `changed`: also run suites remembered as passed (config "memo", off by default).
 * Env:   AGENT_TOOLKIT_NOQUEUE=1 disables the queue, AGENT_TOOLKIT_PRIORITY=1 goes first (only for whoever merges),
 *        AGENT_TOOLKIT_ADAPT=0 disables extra slots on an idle machine, AGENT_TOOLKIT_MEMO=0 disables the pass memo.
 * Exit:  0 ok, 1 a suite failed, 2 usage / config error, 3 not run (waited too long, replaced by a newer run, everything skipped).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');
const { createQueue, QueueGaveUp } = require('./lib/queue');
const { selectSuites, changedFiles } = require('./lib/changed');
const { parseOutput } = require('./lib/parse');
const memoLib = require('./lib/memo');

const argv = process.argv.slice(2);
const flag = f => argv.includes(f);
let cfg;
try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); process.exit(2); }
const words = positional(argv, ['--base', '--config']);
const env = flag('--no-queue') ? { ...process.env, AGENT_TOOLKIT_NOQUEUE: '1' } : process.env;
const queue = createQueue({ ...cfg.queue, env, key: cfg.root });

if (flag('--queue')) {
  const st = queue.status();
  const waiting = queue.tickets().map(t => `waiting: ${t.pool}, pid ${t.pid}, ${Math.round((Date.now() - t.since) / 1000)}s${t.prio ? ', priority' : ''}`);
  console.log([...st.map(s => `${s.pool}: pid ${s.pid}, ${s.ageSec}s`), ...waiting].slice(0, 12).join('\n') || 'queue: free');
  process.exit(0);
}
if (flag('--list')) {
  console.log('suites: ' + cfg.order.join(' '));
  console.log('modes:  ' + ['changed', ...Object.keys(cfg.modes)].map(m => m === 'changed' ? m : `${m}=${cfg.modes[m].join('+')}`).join('  '));
  process.exit(0);
}

const want = new Set();
for (const w of words.length ? words : [cfg.defaultMode]) {
  if (w === 'changed') {
    const files = changedFiles(cfg.root, argValue(argv, '--base'), cfg.changed.base);
    if (!files) { console.log('changed: no git base — running quick'); (cfg.modes.quick || []).forEach(s => want.add(s)); continue; }
    const s = selectSuites(files, cfg.changed, cfg.order);
    console.log(`changed ${files.length} files → ${s.length ? s.join(' ') : 'nothing to test'}`);
    s.forEach(x => want.add(x));
  } else if (cfg.modes[w]) cfg.modes[w].forEach(s => want.add(s));
  else if (cfg.suites[w]) want.add(w);
  else { console.error(`unknown suite or mode: ${w} (try --list)`); process.exit(2); }
}

process.on('exit', () => queue.release());
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { queue.release(); process.exit(130); });

// Each run gets its own TEMP/TMP/TMPDIR so test leftovers (browser profiles, fixtures) never pile up in the OS temp dir.
let runSeq = 0;
function runTmp() {
  const dir = path.join(os.tmpdir(), `agent-toolkit-run-${process.pid}-${++runSeq}`);
  try { fs.mkdirSync(dir, { recursive: true }); return dir; } catch (e) { return null; }
}
const rmTmp = d => { if (d) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); } catch (e) { /* scripts/hygiene.js tmp removes it later */ } };

const poolOf = run => run.pool || ((run.kind || 'exit-code') === 'node-test' ? 'cpu' : 'browser');
const runsOf = name => cfg.suites[name].runs.filter(r => !flag('--no-browser') || poolOf(r) !== 'browser');
const selected = cfg.order.filter(s => want.has(s));
const order = selected.filter(s => runsOf(s).length);
const skipped = selected.filter(s => runsOf(s).length < cfg.suites[s].runs.length).map(s => (order.includes(s) ? s + ' (partly)' : s));
const memo = flag('--fresh') || env.CI || env.AGENT_TOOLKIT_MEMO === '0' ? null : memoLib.open(cfg.root, cfg.memo);
let failed = false;
function finish(code) {
  if (skipped.length) console.log('skipped (--no-browser): ' + skipped.join(' '));
  process.exit(failed ? 1 : code);
}
for (const [index, name] of order.entries()) {
  const t0 = Date.now();
  let before = memo && memo.allowed(words, name) ? memo.snapshot() : null;
  const hit = before && memo.reusable(name, before);
  if (hit) { console.log(`${name} ${hit.pass}/${hit.pass} ok (passed ${Math.round((Date.now() - hit.at) / 60000)} min ago, nothing it depends on changed; --fresh = run)`); continue; }
  let pass = 0, fail = 0, todo = 0, bad = false, queued = 0;
  const details = [];
  for (const run of runsOf(name)) {
    const kind = run.kind || 'exit-code';
    let waited;
    try {
      waited = queue.acquire(poolOf(run), position => {
        const eta = queue.estimate(name);
        console.log(`${name}: waiting for a free test slot, position ${position} (other agents are testing)${eta ? `, this suite takes ~${eta}s` : ''}`);
      });
    } catch (e) {
      if (!(e instanceof QueueGaveUp)) throw e;
      console.log(`NOT RUN: ${order.slice(index).join(' ')} — ${e.message}`);
      finish(3);
    }
    if (before && waited && run === runsOf(name)[0]) before = memo.snapshot();   // editing while queued is fine: what counts is the tree at start
    if (waited >= 2) queued += waited;
    const cmd = run.cmd.map((c, i) => (i === 0 && c === 'node' ? process.execPath : c));
    const tmp = runTmp();
    const opts = {
      cwd: path.resolve(cfg.root, run.cwd || '.'),
      encoding: 'utf8',
      env: { ...process.env, ...(tmp ? { TEMP: tmp, TMP: tmp, TMPDIR: tmp } : {}), ...(run.env || {}) },
      timeout: (run.timeoutSec || 600) * 1000,
      maxBuffer: 64 * 1024 * 1024,
    };
    // Windows cannot spawn .cmd/.bat shims (npm, npx, pnpm, yarn) without a shell; pass one quoted string then.
    const winShim = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$|\.(cmd|bat)$/i.test(cmd[0]);
    const r = winShim
      ? spawnSync(cmd.map(a => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' '), { ...opts, shell: true })
      : spawnSync(cmd[0], cmd.slice(1), opts);
    queue.release();
    rmTmp(tmp);
    const out = (r.stdout || '') + (r.stderr || '');
    if (flag('--verbose')) console.log(out);
    const p = parseOutput(kind, out + (r.error ? '\n' + r.error.message : ''), r.error ? -1 : r.status);
    pass += p.pass; fail += p.fail; todo += p.todo; details.push(...p.details);
    if (r.status !== 0 || p.fail > 0 || r.error) bad = true;
  }
  failed = failed || bad;
  const secs = (Date.now() - t0) / 1000;
  if (!bad) queue.recordDuration(name, secs - queued);
  if (memo && bad) memo.forget(name);
  else if (before && pass && runsOf(name).length === cfg.suites[name].runs.length) memo.record(name, before, { pass });
  console.log(`${name} ${pass}/${pass + fail} ${bad ? 'FAIL' : 'ok'}${todo ? `, ${todo} todo` : ''}${queued ? `, queued ${queued}s` : ''} (${secs.toFixed(0)}s)`);
  if (bad && !flag('--verbose')) details.slice(0, 40).forEach(d => console.log('  ' + d));
}
finish(order.length || !skipped.length ? 0 : 3);   // everything skipped = nothing was checked
