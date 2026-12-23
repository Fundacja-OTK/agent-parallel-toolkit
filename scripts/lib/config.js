'use strict';
// Loads agent-toolkit.json from the repository root (or --config <file>) and fills in defaults.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CONFIG_NAME = 'agent-toolkit.json';

function repoRoot(cwd = process.cwd()) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  return r.status === 0 ? path.resolve(r.stdout.trim()) : path.resolve(cwd);
}

/** Value of `--name value` in argv, or undefined. */
function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** argv without flags and without the values of the given value-taking flags. */
function positional(argv, valueFlags = []) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (valueFlags.includes(argv[i])) { i++; continue; }
    if (!argv[i].startsWith('--')) out.push(argv[i]);
  }
  return out;
}

function fail(msg) { const e = new Error(msg); e.code = 'CONFIG'; throw e; }

function validate(cfg) {
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) fail('config must be a JSON object');
  for (const [name, s] of Object.entries(cfg.suites || {})) {
    if (!/^[\w-]+$/.test(name)) fail(`suite name "${name}": use letters, digits, - and _ only`);
    if (!s || !Array.isArray(s.runs) || !s.runs.length) fail(`suite "${name}": "runs" must be a non-empty array`);
    for (const r of s.runs) {
      if (!Array.isArray(r.cmd) || !r.cmd.length || !r.cmd.every(x => typeof x === 'string')) fail(`suite "${name}": every run needs "cmd": ["program", "arg", ...]`);
      if (r.kind && !['node-test', 'pass-fail', 'exit-code'].includes(r.kind)) fail(`suite "${name}": unknown kind "${r.kind}"`);
    }
  }
  for (const [mode, list] of Object.entries(cfg.modes || {})) {
    if (!Array.isArray(list)) fail(`mode "${mode}" must be an array of suite names`);
    for (const s of list) if (!(cfg.suites || {})[s]) fail(`mode "${mode}" refers to unknown suite "${s}"`);
  }
  const ch = cfg.changed || {};
  for (const key of ['rules', 'extra']) {
    for (const r of ch[key] || []) {
      if (typeof r.match !== 'string') fail(`changed.${key}: every rule needs "match" (a regular expression string)`);
      try { new RegExp(r.match); } catch (e) { fail(`changed.${key}: bad regex ${r.match}`); }
      if (r.suites !== null && !Array.isArray(r.suites)) fail(`changed.${key}: "suites" must be an array or null`);
      for (const s of r.suites || []) if (!(cfg.suites || {})[s]) fail(`changed.${key}: unknown suite "${s}"`);
    }
  }
  for (const [s, list] of Object.entries((cfg.memo || {}).suites || {})) {
    if (!(cfg.suites || {})[s]) fail(`memo.suites: unknown suite "${s}"`);
    if (!Array.isArray(list)) fail(`memo.suites.${s}: must be an array of regular expressions (paths that cannot affect the suite)`);
    for (const re of list) try { new RegExp(re); } catch (e) { fail(`memo.suites.${s}: bad regex ${re}`); }
  }
  return cfg;
}

/**
 * Returns the merged config. `root` is the git top-level of `cwd` (or cwd outside git).
 * Missing file = defaults (one "unit" suite running `node --test`).
 */
function loadConfig({ cwd = process.cwd(), file } = {}) {
  const root = repoRoot(cwd);
  const p = file ? path.resolve(cwd, file) : path.join(root, CONFIG_NAME);
  let raw = {};
  if (fs.existsSync(p)) {
    try { raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail(`${path.basename(p)}: invalid JSON (${e.message})`); }
  } else if (file) fail(`config not found: ${p}`);
  validate(raw);
  const suites = raw.suites || { unit: { runs: [{ cmd: ['node', '--test'], kind: 'node-test', pool: 'cpu' }] } };
  const order = raw.order || Object.keys(suites);
  return {
    root,
    file: fs.existsSync(p) ? p : null,
    suites,
    order: order.filter(s => suites[s]),
    modes: { quick: [order[0]], full: order.slice(), ...(raw.modes || {}) },
    defaultMode: raw.default || 'quick',
    changed: { always: [order[0]], unmatched: [order[0]], rules: [], extra: [], base: ['origin/main', 'main'], ...(raw.changed || {}) },
    queue: { name: 'agent-toolkit', pools: { cpu: 1, browser: 'cpus/4' }, staleMinutes: 15, maxWaitMinutes: 20, ...(raw.queue || {}) },
    worktree: { dir: '../' + path.basename(root) + '-wt', branchPrefix: 'feat/', base: 'main', links: [], neverLink: ['.cache'], reproducible: ['node_modules'], minIdleHours: 3, ...(raw.worktree || {}) },
    memo: { suites: {}, skipIgnored: ['node_modules', '.cache'], maxAgeHours: 24, ...(raw.memo || {}) },
    merge: { after: [], tests: [], revertEolOnly: true, ...(raw.merge || {}) },
    map: { out: 'docs/MAP.md', sections: [], extract: [], ...(raw.map || {}) },
    hygiene: { tmpPrefixes: [], ...(raw.hygiene || {}) },
  };
}

module.exports = { CONFIG_NAME, loadConfig, repoRoot, argValue, positional, validate };
