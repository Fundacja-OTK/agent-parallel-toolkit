# Token economy

Every line an agent reads is paid for — usually several times, because it stays in context. The cheapest token is the one never printed.

## Output

- Tools print summaries by default and the full log only on request (`--verbose`). Failures: names + ≤ 4 lines each, lines cut at 200 chars.
- Merge conflicts: file names and conflict hunks only (`merge-branch.js`). Deploys: ≤ 8 lines (`ship` scripts with a `--dry-run`).
- Diagnostics print IDs and counts, never raw records (this also keeps personal data out of transcripts).
- When you add a tool that can produce a lot of output, add a terse mode first.
- Shell: trim with `| tail`, `| cut -c1-200`, silence line-ending warnings (`2>/dev/null`).

## Input

- A **generated repo map** (`code-map.js` → `docs/MAP.md`): files with line counts, routes / actions / commands with `file:line`, test suites.
  Generated, so it cannot go stale; a unit test runs `--check`. Agents read it before exploring.
- Large files: `grep -n` and read a line range, never the whole file. Mark big files in the map.
- One doc per screen / module / integration instead of one giant doc; agents read only what they work on.
- Briefs point to files instead of pasting them.

## Work

- Model by difficulty (see [worker-brief.md](worker-brief.md)).
- One run per change; no reruns without code changes; narrowest suite.
- Don't wait idle: background tests, continue with the next part.
- Revert line-ending-only diffs automatically (`revert-eol.js`) — otherwise every status/diff is noise.
- Reports: conclusions, not file dumps. ≤ 15 lines.
- Merging and deploying happen in a subagent; only the summary reaches the main conversation.
