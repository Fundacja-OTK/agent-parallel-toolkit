'use strict';
// Turns verbose test output into counts + a few failure lines. Supported kinds:
//   node-test  node:test output, spec ("ℹ pass 3") or TAP ("# pass 3") reporter; todo tests never count as failures
//   pass-fail  any runner printing "PASS name" / "FAIL name" lines, or mocha-style "  ✔ name" / "  ✖ name"
//   exit-code  only the exit status matters; on failure the last error-looking lines are shown
const MAX_LINE = 200;
const cut = s => (s.length > MAX_LINE ? s.slice(0, MAX_LINE - 1) + '…' : s);

function parseOutput(kind, out, status) {
  const lines = out.split(/\r?\n/);
  let pass = 0, fail = 0, todo = 0;
  const details = [];
  if (kind === 'node-test') {
    const num = name => { const m = out.match(new RegExp(`^(?:ℹ|#) ${name} (\\d+)`, 'm')); return m ? Number(m[1]) : 0; };
    pass = num('pass'); fail = num('fail'); todo = num('todo');
    const spec = lines.findIndex(l => /^✖ failing tests/.test(l));
    if (fail > 0 && spec >= 0) {
      let skip = false;
      for (const l of lines.slice(spec + 1)) {
        if (!l.trim() || /^test at /.test(l)) continue;
        if (/^✖ /.test(l)) { skip = / # (TODO|todo)/.test(l) || / # /.test(l); if (!skip) details.push(cut(l.trim())); continue; }
        if (!skip && details.length && details.length < 5 * fail) details.push('  ' + cut(l.trim()));
      }
    } else if (fail > 0) {
      lines.forEach((l, i) => {
        const m = /^\s*not ok \d+ - (.*)$/.exec(l);
        if (!m || /# (TODO|SKIP)/i.test(m[1])) return;
        details.push('✖ ' + cut(m[1]));
        const err = lines.slice(i + 1, i + 12).find(x => /^\s+(error|message):/.test(x));
        if (err) details.push('  ' + cut(err.trim()));
      });
    }
  } else if (kind === 'pass-fail') {
    lines.forEach((l, i) => {
      if (/^PASS\b|^\s+✔ /.test(l)) pass++;
      else if (/^FAIL\b|^\s+✖ /.test(l)) {
        fail++; details.push(cut(l.trim()));
        if (/✖/.test(l) && lines[i + 1] && /^\s{6}/.test(lines[i + 1])) details.push('  ' + cut(lines[i + 1].trim()));
      }
    });
  } else {
    if (status === 0) pass = 1; else fail = 1;
  }
  if (status !== 0 && !details.length) {
    const errs = lines.filter(l => /error|fail|exception/i.test(l));
    details.push(...(errs.length ? errs : lines.filter(l => l.trim())).slice(-8).map(cut));
  }
  return { pass, fail, todo, details };
}

module.exports = { parseOutput, cut };
