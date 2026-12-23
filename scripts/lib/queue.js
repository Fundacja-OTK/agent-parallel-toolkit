'use strict';
// Machine-wide test queue. Every repo / worktree / agent on one computer shares the same slots, so N agents
// running tests at once do not overload the machine. A slot is a directory in the OS temp dir (mkdir is atomic)
// holding the owner's PID. Dead PID or a slot older than `staleMinutes` = free. No daemon, no dependencies.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const sleep = ms => Atomics.wait(sleepBuf, 0, 0, ms);

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Pool size: a number or "cpus/<n>" (at least 1). */
function poolSize(spec, cpus = os.cpus().length) {
  if (typeof spec === 'number') return Math.max(1, Math.floor(spec));
  const m = /^cpus\/(\d+)$/.exec(String(spec || ''));
  if (m) return Math.max(1, Math.floor(cpus / Number(m[1])));
  const n = Number(spec);
  return n >= 1 ? Math.floor(n) : 1;
}

const cpuTimes = () => os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.tot += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, tot: 0 });
/** Idle share (0-1) between two cpuTimes() samples, or null when the interval is empty. */
const idleShare = (a, b) => (a && b && b.tot - a.tot > 0 ? (b.idle - a.idle) / (b.tot - a.tot) : null);
/** Adaptive capacity: the base pool always works; one extra slot (more for big pools) only when the machine has headroom. */
function adaptiveSize(baseSize, { idle = null, freeMem = os.freemem(), minIdle = 0.45, minFreeGb = 4 } = {}) {
  const spare = idle != null && idle >= minIdle && freeMem >= minFreeGb * 2 ** 30;
  return spare ? baseSize + Math.max(1, Math.floor(baseSize / 3)) : baseSize;
}

function createQueue({ name = 'agent-toolkit', pools = { cpu: 1 }, staleMinutes = 15, maxWaitMinutes = 20, dir, alive = isAlive, env = process.env, adaptive = true } = {}) {
  const base = dir || path.join(os.tmpdir(), `${name}-queue`);
  const slotsDir = path.join(base, 'slots');
  const statsFile = path.join(base, 'durations.json');
  const disabled = env.AGENT_TOOLKIT_NOQUEUE === '1';
  let held = null;

  function stale(slot) {
    try {
      const pid = Number(fs.readFileSync(path.join(slot, 'pid'), 'utf8'));
      if (Date.now() - fs.statSync(slot).mtimeMs > staleMinutes * 60000) return true;
      return !alive(pid);
    } catch (e) {
      // directory without pid file: being created right now, or abandoned
      try { return Date.now() - fs.statSync(slot).mtimeMs > 5000; } catch (e2) { return false; }
    }
  }

  let prevCpu = null;
  function tryAcquire(pool) {
    const baseSize = poolSize(pools[pool] ?? 1);
    const now = cpuTimes();
    const size = adaptive && env.AGENT_TOOLKIT_ADAPT !== '0' ? adaptiveSize(baseSize, { idle: idleShare(prevCpu, now) }) : baseSize;
    prevCpu = now;
    const scan = adaptive ? baseSize + Math.max(1, Math.floor(baseSize / 3)) : baseSize;   // also reaps stale slots above the current capacity
    for (let i = size; i < scan; i++) { const s = path.join(slotsDir, `${pool}-${i}`); if (fs.existsSync(s) && stale(s)) { try { fs.rmSync(s, { recursive: true, force: true }); } catch (e) { /* ok */ } } }
    fs.mkdirSync(slotsDir, { recursive: true });
    for (let i = 0; i < size; i++) {
      const slot = path.join(slotsDir, `${pool}-${i}`);
      if (fs.existsSync(slot) && stale(slot)) { try { fs.rmSync(slot, { recursive: true, force: true }); } catch (e) { /* someone else cleans up */ } }
      try {
        fs.mkdirSync(slot);
        fs.writeFileSync(path.join(slot, 'pid'), String(process.pid));
        held = slot;
        return true;
      } catch (e) { /* taken */ }
    }
    return false;
  }

  /** Blocks until a slot in `pool` is free. Returns seconds waited. `onWait()` is called once if we have to wait. */
  function acquire(pool, onWait) {
    if (disabled) return 0;
    const t0 = Date.now();
    let told = false;
    for (;;) {
      try { if (tryAcquire(pool)) return Math.round((Date.now() - t0) / 1000); } catch (e) { return 0; }   // temp dir unusable: run unqueued
      if (!told && onWait) { told = true; onWait(); }
      if (Date.now() - t0 > maxWaitMinutes * 60000) return Math.round((Date.now() - t0) / 1000);   // never wait forever
      sleep(500 + Math.floor(Math.random() * 500));
    }
  }

  function release() {
    if (!held) return;
    try { fs.rmSync(held, { recursive: true, force: true }); } catch (e) { /* becomes stale later */ }
    held = null;
  }

  /** Live slots: [{pool, pid, ageSec}] (stale ones are removed). */
  function status() {
    let names = [];
    try { names = fs.readdirSync(slotsDir); } catch (e) { return []; }
    const out = [];
    for (const n of names) {
      const slot = path.join(slotsDir, n);
      if (stale(slot)) { try { fs.rmSync(slot, { recursive: true, force: true }); } catch (e) { /* ok */ } continue; }
      let pid = 0;
      try { pid = Number(fs.readFileSync(path.join(slot, 'pid'), 'utf8')); } catch (e) { /* ok */ }
      out.push({ pool: n.replace(/-\d+$/, ''), pid, ageSec: Math.round((Date.now() - fs.statSync(slot).mtimeMs) / 1000) });
    }
    return out;
  }

  const readStats = () => { try { const o = JSON.parse(fs.readFileSync(statsFile, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } };
  /** Remembers the last 5 durations of a suite (for ETA lines). */
  function recordDuration(suite, secs) {
    const st = readStats();
    st[suite] = (Array.isArray(st[suite]) ? st[suite] : []).concat(Math.round(secs)).slice(-5);
    try { fs.mkdirSync(base, { recursive: true }); fs.writeFileSync(statsFile, JSON.stringify(st)); } catch (e) { /* stats are optional */ }
  }
  function estimate(suite) {
    const a = (readStats()[suite] || []).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  return { acquire, release, status, recordDuration, estimate, dir: base, disabled };
}

module.exports = { createQueue, poolSize, adaptiveSize, idleShare, cpuTimes, isAlive };
