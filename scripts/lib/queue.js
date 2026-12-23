'use strict';
// Machine-wide test queue. Every repo / worktree / agent on one computer shares the same slots, so N agents
// running tests at once do not overload the machine. A slot is a directory in the OS temp dir (mkdir is atomic)
// holding the owner's PID. Dead PID or a slot older than `staleMinutes` = free. No daemon, no dependencies.
//
// Fairness: every waiting run registers a ticket (waiting/<pid>.json) before its first attempt, so a newcomer cannot overtake.
//   order       AGENT_TOOLKIT_PRIORITY=1 first (for whoever merges), then by the time the slot was requested
//   superseded  a newer run with the same `key` (checkout) replaces an older one that has not started anything yet
//   gave up     after `maxWaitMinutes` the run does NOT start anyway (that would overload the machine exactly when it is busiest)
// The last two throw QueueGaveUp: the caller must report "not run" and exit non-zero, never "ok".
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

class QueueGaveUp extends Error {}

/** Does ticket a go before ticket b? Tickets: { prio, since, pid }. */
function goesBefore(a, b) {
  if ((a.prio || 0) !== (b.prio || 0)) return (a.prio || 0) > (b.prio || 0);
  return a.since !== b.since ? a.since < b.since : a.pid < b.pid;
}

function createQueue({ name = 'agent-toolkit', pools = { cpu: 1 }, staleMinutes = 15, maxWaitMinutes = 20, pollMs = 500, key = '', pid = process.pid, dir, alive = isAlive, env = process.env, adaptive = true } = {}) {
  const base = dir || path.join(os.tmpdir(), `${name}-queue`);
  const slotsDir = path.join(base, 'slots');
  const waitDir = path.join(base, 'waiting');
  const ticketFile = path.join(waitDir, `${pid}.json`);
  const prio = env.AGENT_TOOLKIT_PRIORITY === '1' ? 1 : 0;
  const firstSeen = Date.now();
  let started = false;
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

  /** Written via rename: a reader never sees a half-written ticket. */
  function writeTicket(t) {
    fs.mkdirSync(waitDir, { recursive: true });
    const tmp = ticketFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(t));
    try { fs.renameSync(tmp, ticketFile); } catch (e) { fs.rmSync(tmp, { force: true }); fs.writeFileSync(ticketFile, JSON.stringify(t)); }   // Windows: target open in a reader
  }
  const dropTicket = () => { try { fs.rmSync(ticketFile, { force: true }); } catch (e) { /* dead PID is cleaned up by others */ } };
  /** Tickets of live waiting runs, in queue order. */
  function tickets() {
    let names = [];
    try { names = fs.readdirSync(waitDir).filter(n => n.endsWith('.json')); } catch (e) { return []; }
    const out = [];
    for (const n of names) {
      let t; try { t = JSON.parse(fs.readFileSync(path.join(waitDir, n), 'utf8')); } catch (e) { continue; }
      if (t.pid === pid || alive(t.pid)) out.push(t);
      else try { fs.rmSync(path.join(waitDir, n), { force: true }); } catch (e) { /* ok */ }
    }
    return out.sort((a, b) => (goesBefore(a, b) ? -1 : 1));
  }

  let prevCpu = null;
  /** `ahead` = how many free slots to leave for earlier tickets. */
  function tryAcquire(pool, ahead) {
    const baseSize = poolSize(pools[pool] ?? 1), now = cpuTimes();
    const size = adaptive && env.AGENT_TOOLKIT_ADAPT !== '0' ? adaptiveSize(baseSize, { idle: idleShare(prevCpu, now) }) : baseSize;
    prevCpu = now;
    fs.mkdirSync(slotsDir, { recursive: true });
    for (let i = 0; i < size; i++) {
      const slot = path.join(slotsDir, `${pool}-${i}`);
      if (fs.existsSync(slot) && stale(slot)) { try { fs.rmSync(slot, { recursive: true, force: true }); } catch (e) { /* someone else cleans up */ } }
      if (fs.existsSync(slot) || ahead-- > 0) continue;
      try {
        fs.mkdirSync(slot);
        fs.writeFileSync(path.join(slot, 'pid'), String(pid));
        held = slot;
        return true;
      } catch (e) { /* taken */ }
    }
    return false;
  }

  /** Blocks until a slot in `pool` is free. Returns seconds waited; throws QueueGaveUp. `onWait(position)` is called once if we have to wait. */
  function acquire(pool, onWait) {
    if (disabled) return 0;
    const t0 = Date.now();
    let told = false;
    const me = { pid, pool, prio, since: t0, key, run: firstSeen, started };
    try { writeTicket(me); } catch (e) { return 0; }   // temp dir unusable: run unqueued
    try {
      for (;;) {
        const all = tickets();
        const newer = !started && key && all.find(t => t.pid !== pid && t.key === key && t.prio >= prio && (t.run > firstSeen || (t.run === firstSeen && t.pid > pid)));
        if (newer) throw new QueueGaveUp(`replaced by a newer run from the same checkout (pid ${newer.pid})`);
        const ahead = all.filter(t => t.pid !== pid && t.pool === pool && goesBefore(t, me)).length;
        if (tryAcquire(pool, ahead)) { started = true; return Math.round((Date.now() - t0) / 1000); }
        if (!told && onWait) { told = true; onWait(ahead + 1); }
        if (Date.now() - t0 >= maxWaitMinutes * 60000) throw new QueueGaveUp(`no free test slot for ${maxWaitMinutes} min; try later (--queue shows who is testing)`);
        sleep(pollMs + Math.floor(Math.random() * pollMs));
      }
    } finally { dropTicket(); }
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

  return { acquire, release, status, tickets, recordDuration, estimate, dir: base, disabled };
}

module.exports = { createQueue, QueueGaveUp, goesBefore, poolSize, adaptiveSize, idleShare, cpuTimes, isAlive };
