# Test queue and terse output

## Problem

Six agents each start a test run that uses every core (`node --test` parallelises by default; browsers are worse). The machine thrashes,
everything takes 5× longer, timeouts look like failures, and each agent reads 2 000 lines of log to find one failing assertion.

## `scripts/check.js`

- **One line per suite**: `unit 85/85 ok (6s)`; on failure only test names + a few lines of the message. `--verbose` for the full log.
- **Machine-wide queue**: before each run the script takes a slot in a pool shared by *every* checkout on the computer. Slots are
  directories in the OS temp dir (`mkdir` is atomic) holding the PID; a dead PID or a slot older than `staleMinutes` is reclaimed.
  Default pools: `cpu` = 1 run at a time (the runner itself is parallel), `browser` = cores / 4. Nobody waits longer than `maxWaitMinutes`.
  A waiting run prints one line ("waiting for a free test slot … this suite takes ~40s", from the median of recent durations).
- **`changed` mode**: suites chosen from `git diff` against the merge-base with `main` (+ untracked files), via path rules in
  `agent-toolkit.json`. Docs-only changes run nothing. Unknown paths run a conservative default. Cross-cutting suites use `extra` rules.
- Parsers: `node-test` (spec or TAP; `todo` tests = known bugs, never failures), `pass-fail` (`PASS x` / `FAIL x` / `✔` / `✖` lines —
  make custom e2e runners print these), `exit-code`.

## Habits for agents

- Run tests **in the background** and continue with the next part of the task (next file, docs, reviewing your own diff).
- Narrowest suite while working; `check.js changed` once at the end; one run per change, never a rerun without a code change.
- Only ever run tests through `check.js`, so the queue sees them.
- Mark known bugs as `todo` with a reason instead of deleting the test; remove `todo` when the fix lands.

## Suggested tiers

| When | Command |
|---|---|
| after every change | `check.js changed` |
| quick logic check | `check.js quick` |
| before deploying a backend | integration + security suites |
| before a big merge / release | `check.js full` |
| daily / after production deploy | read-only production probes with a hard request budget (in CI) |

Offline suites must not touch the network: block real hosts in the test harness so an accidental call fails loudly.
