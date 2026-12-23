# Test queue and terse output

## Problem

Six agents each start a test run that uses every core (`node --test` parallelises by default; browsers are worse). The machine thrashes,
everything takes 5× longer, timeouts look like failures, and each agent reads 2 000 lines of log to find one failing assertion.

## `scripts/check.js`

- **One line per suite**: `unit 85/85 ok (6s)`; on failure only test names + a few lines of the message. `--verbose` for the full log.
- **Machine-wide queue**: before each run the script takes a slot in a pool shared by *every* checkout on the computer. Slots are
  directories in the OS temp dir (`mkdir` is atomic) holding the PID; a dead PID or a slot older than `staleMinutes` is reclaimed.
  Default pools: `cpu` = 1 run at a time (the runner itself is parallel), `browser` = cores / 4.
  A waiting run prints one line ("waiting for a free test slot … this suite takes ~40s", from the median of recent durations).
- **Fair order**: a run registers before its first attempt, slots go by request time. Random retry looks harmless with three runs; with thirty,
  short runs starve for hours. `AGENT_TOOLKIT_PRIORITY=1` goes first: only for whoever merges (`merge-branch.js` sets it), because everyone
  else is waiting for that result.
- **One waiting run per checkout**: a newer run replaces an older one that has not started anything. Its result would be outdated anyway.
- **Gives up, never piles on**: after `maxWaitMinutes` the run prints `NOT RUN: <suites>` and exits with 3. Starting anyway would overload
  the machine exactly when it is busiest; exiting with 0 would look like a pass.
- **`--no-browser`**: no run from the `browser` pool in any suite (`browser` is also the default pool for kinds other than `node-test`);
  the last line lists what was skipped, so nobody mistakes it for a full result.
- **Pass memo** (config `memo`, opt-in): in `changed`, a listed suite is skipped if the whole tree, git-ignored config, dependencies and
  environment are the same as when it passed, apart from paths you declared harmless. Do not derive this from the `changed` rules: they
  map a diff to suites, they do not know dependencies, so a fix in a shared file would silently skip the suites it broke.
- **`changed` mode**: suites chosen from `git diff` against the merge-base with `main` (+ untracked files), via path rules in
  `agent-toolkit.json`. Docs-only changes run nothing. Unknown paths run a conservative default. Cross-cutting suites use `extra` rules.
- Parsers: `node-test` (spec or TAP; `todo` tests = known bugs, never failures), `pass-fail` (`PASS x` / `FAIL x` / `✔` / `✖` lines —
  make custom e2e runners print these), `exit-code`.

## Habits for agents

- Run tests **in the background** and continue with the next part of the task (next file, docs, reviewing your own diff).
- Authors run only the narrow suite of their own part, at most `check.js changed --no-browser` once at the end. The wide suites run **once**, after
  merging, by the merger ([why](wave-manager.md#two-ways-to-stall-a-wave)). Never a rerun without a code change.
- Only ever run tests through `check.js`, so the queue sees them.
- Mark known bugs as `todo` with a reason instead of deleting the test; remove `todo` when the fix lands.

## Suggested tiers

| When | Command |
|---|---|
| author, while working | `check.js <own suite>` |
| author, once at the end | `check.js changed --no-browser` |
| merger, after a batch of merges | `check.js changed` |
| quick logic check | `check.js quick` |
| before deploying a backend | integration + security suites |
| before a big merge / release | `check.js full` |
| daily / after production deploy | read-only production probes with a hard request budget (in CI) |

Offline suites must not touch the network: block real hosts in the test harness so an accidental call fails loudly.
