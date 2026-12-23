#!/usr/bin/env node
'use strict';
// Claude subscription usage (5-hour and weekly windows): percentages and reset times only - never prints or stores the token.
// Useful for a wave manager that must stop launching workers near a limit (see docs/handoff.md).
//   node scripts/claude-usage.js [--json]
// Source: the endpoint Claude Code's /usage uses (GET /api/oauth/usage), with the token Claude Code keeps in ~/.claude/.credentials.json.
// Unofficial and undocumented - it may change; failures print one short line and exit 1.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let tok;
try { tok = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8')).claudeAiOauth.accessToken; }
catch (e) { console.log('no Claude credentials (sign in with Claude Code)'); process.exit(1); }

(async () => {
  const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
    headers: { Authorization: 'Bearer ' + tok, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-usage-check' },
  });
  tok = null;
  if (!r.ok) { console.log('usage: HTTP ' + r.status); process.exit(1); }
  const d = await r.json();
  if (process.argv.includes('--json')) { console.log(JSON.stringify(d)); return; }
  const fmt = iso => (iso ? new Date(iso).toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '-');
  for (const [k, label] of [['five_hour', '5 h'], ['seven_day', 'week'], ['seven_day_opus', 'week Opus'], ['seven_day_sonnet', 'week Sonnet']]) {
    const x = d[k];
    if (x && x.utilization != null) console.log(`${label}: ${Math.round(x.utilization)}% - resets ${fmt(x.resets_at)}`);
  }
})().catch(e => { console.log('usage: error ' + String(e && e.message).slice(0, 80)); process.exit(1); });
