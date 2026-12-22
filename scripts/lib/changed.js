'use strict';
// Picks test suites from changed paths. Config (agent-toolkit.json → "changed"):
//   rules     first matching rule wins; "suites": null = needs no tests (docs), [] = only the "always" suites
//   extra     every matching rule adds its suites (cross-cutting suites, e.g. "flows" or "perf")
//   unmatched suites for a path no rule matches (be conservative: an unknown path should run something)
//   always    added whenever at least one changed path needs tests
const { spawnSync } = require('node:child_process');

function selectSuites(files, changed, order) {
  const rules = (changed.rules || []).map(r => ({ re: new RegExp(r.match), suites: r.suites }));
  const extra = (changed.extra || []).map(r => ({ re: new RegExp(r.match), suites: r.suites || [] }));
  const want = new Set();
  let relevant = 0;
  for (const raw of files) {
    const f = raw.replace(/\\/g, '/');
    const rule = rules.find(r => r.re.test(f));
    const extras = extra.filter(r => r.re.test(f));
    if (rule && rule.suites === null && !extras.length) continue;
    relevant++;
    (rule ? rule.suites || [] : changed.unmatched || []).forEach(s => want.add(s));
    extras.forEach(r => r.suites.forEach(s => want.add(s)));
  }
  if (!relevant) return [];
  (changed.always || []).forEach(s => want.add(s));
  return order.filter(s => want.has(s));
}

/** Changed + untracked files relative to the merge-base with the first existing base candidate. null = no git. */
function changedFiles(root, baseRef, candidates = ['origin/main', 'main']) {
  const git = a => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  let base = baseRef;
  if (!base) {
    for (const c of candidates) {
      const r = git(['merge-base', 'HEAD', c]);
      if (r.status === 0 && r.stdout.trim()) { base = r.stdout.trim(); break; }
    }
  }
  if (!base) base = 'HEAD~1';
  const diff = git(['diff', '--name-only', base]);
  if (diff.status !== 0) return null;
  const untracked = git(['ls-files', '-o', '--exclude-standard']).stdout || '';
  return [...new Set((diff.stdout + '\n' + untracked).split('\n').map(s => s.trim()).filter(Boolean))];
}

module.exports = { selectSuites, changedFiles };
