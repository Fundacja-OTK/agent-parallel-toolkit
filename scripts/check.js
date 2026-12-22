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
 * Flags: --base <ref> (for changed), --config <file>, --verbose (full log), --no-queue.
 * Env:   AGENT_TOOLKIT_NOQUEUE=1 disables the queue.
 * Exit:  0 ok, 1 a suite failed, 2 usage / config error.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig, argValue, positional } = require('./lib/config');
const { createQueue } = require('./lib/queue');
const { selectSuites, changedFiles } = require('./lib/changed');
const { parseOutput } = require('./lib/parse');

const argv = process.argv.slice(2);
const flag = f => argv.includes(f);
let cfg;
try { cfg = loadConfig({ file: argValue(argv, '--config') }); } catch (e) { console.error(e.message); process.exit(2); }
const words = positional(argv, ['--base', '--config']);
const env = flag('--no-queue') ? { ...process.env, AGENT_TOOLKIT_NOQUEUE: '1' } : process.env;
const queue = createQueue({ ...cfg.queue, env });

if (flag('--queue')) {
  const st = queue.status();
  console.log(st.length ? st.map(s => `${s.pool}: pid ${s.pid}, ${s.ageSec}s`).join('\n') : 'queue: free');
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

let failed = false;
for (const name of cfg.order.filter(s => want.has(s))) {
  const t0 = Date.now();
  let pass = 0, fail = 0, todo = 0, bad = false, queued = 0;
  const details = [];
  for (const run of cfg.suites[name].runs) {
    const kind = run.kind || 'exit-code';
    const waited = queue.acquire(run.pool || (kind === 'node-test' ? 'cpu' : 'browser'), () => {
      const eta = queue.estimate(name);
      console.log(`${name}: waiting for a free test slot (other agents are testing)${eta ? `, this suite takes ~${eta}s` : ''}`);
    });
    if (waited >= 2) queued += waited;
    const cmd = run.cmd.map((c, i) => (i === 0 && c === 'node' ? process.execPath : c));
    const opts = {
      cwd: path.resolve(cfg.root, run.cwd || '.'),
      encoding: 'utf8',
      env: { ...process.env, ...(run.env || {}) },
      timeout: (run.timeoutSec || 600) * 1000,
      maxBuffer: 64 * 1024 * 1024,
    };
    // Windows cannot spawn .cmd/.bat shims (npm, npx, pnpm, yarn) without a shell; pass one quoted string then.
    const winShim = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$|\.(cmd|bat)$/i.test(cmd[0]);
    const r = winShim
      ? spawnSync(cmd.map(a => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' '), { ...opts, shell: true })
      : spawnSync(cmd[0], cmd.slice(1), opts);
    queue.release();
    const out = (r.stdout || '') + (r.stderr || '');
    if (flag('--verbose')) console.log(out);
    const p = parseOutput(kind, out + (r.error ? '\n' + r.error.message : ''), r.error ? -1 : r.status);
    pass += p.pass; fail += p.fail; todo += p.todo; details.push(...p.details);
    if (r.status !== 0 || p.fail > 0 || r.error) bad = true;
  }
  failed = failed || bad;
  const secs = (Date.now() - t0) / 1000;
  if (!bad) queue.recordDuration(name, secs - queued);
  console.log(`${name} ${pass}/${pass + fail} ${bad ? 'FAIL' : 'ok'}${todo ? `, ${todo} todo` : ''}${queued ? `, queued ${queued}s` : ''} (${secs.toFixed(0)}s)`);
  if (bad && !flag('--verbose')) details.slice(0, 40).forEach(d => console.log('  ' + d));
}
process.exit(failed ? 1 : 0);
