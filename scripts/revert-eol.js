#!/usr/bin/env node
'use strict';
/**
 * Reverts tracked files whose only change is line endings (CRLF ↔ LF). Generators and copy scripts on Windows often
 * rewrite files with different EOLs; without this every run shows dozens of "changed" files and agents waste tokens
 * (and merges conflict) on diffs that are not real.
 *   node scripts/revert-eol.js [--dry-run] [-- <paths…>]
 */
const { spawnSync } = require('node:child_process');
const { repoRoot } = require('./lib/config');

function revertEolOnly(root, { dryRun = false, paths = [] } = {}) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  const modified = git('diff', '--name-only', '--', ...paths).stdout.split('\n').map(s => s.trim()).filter(Boolean);
  const eolOnly = modified.filter(f => git('diff', '--ignore-cr-at-eol', '--quiet', '--', f).status === 0);
  if (!dryRun && eolOnly.length) git('checkout', '-q', '--', ...eolOnly);
  return { modified: modified.length, reverted: eolOnly };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf('--');
  const res = revertEolOnly(repoRoot(), { dryRun: argv.includes('--dry-run'), paths: sep >= 0 ? argv.slice(sep + 1) : [] });
  console.log(`${res.reverted.length} of ${res.modified} modified files differed only in line endings${argv.includes('--dry-run') ? ' (dry run)' : ' — reverted'}`);
}
module.exports = { revertEolOnly };
