# agent-parallel-toolkit

Dependency-free scripts and playbooks for running **many AI coding agents in parallel on one repository** — without them overloading
the machine, colliding on files, drowning in logs, or deleting each other's `node_modules`.

Extracted from a real project where a "wave manager" session ran 6–12 workers at a time (Claude Code subagents, but nothing here is
tied to one vendor).

## Problems it solves

| Problem | Fix |
|---|---|
| N agents start test runs at once; the machine thrashes; timeouts look like failures | **machine-wide test queue** shared by every checkout: fair order, priority for the merger, gives up instead of piling on (`scripts/check.js`) |
| Agents read thousands of log lines to find one failure | **one line per suite**, failures as names + a few lines |
| Agents re-run a suite that already passed on an unchanged tree | **pass memo** (opt-in, per suite): skipped in `changed` only if nothing but declared harmless paths changed; `--fresh` overrides (`scripts/lib/memo.js`) |
| Test leftovers (browser profiles, fixtures) pile up in the OS temp dir; merged worktrees linger | **per-run temp dirs** + `scripts/hygiene.js` (report first, `<section> --apply` to clean) |
| The wave manager launches workers into an exhausted usage window | **`scripts/claude-usage.js`**: subscription usage as percentages and reset times only |
| Agents run every suite after every edit | **`changed` mode**: suites chosen from `git diff` via path rules |
| Parallel agents edit the same files | **one package = one branch = one worktree** with an explicit file scope ([wave manager](docs/wave-manager.md)) |
| Cleanup scripts delete somebody's unsaved work, notes or local config | **refusing cleanup**: only inside `worktree.dir`, any doubt = keep (`worktree.js prune`, `hygiene.js wt`) |
| Removing a worktree on Windows deletes the main repo's `node_modules` through a junction | **safe worktrees** (`scripts/worktree.js`) |
| Merge conflicts and generated files eat the context | **terse merges** with hunks only + regeneration after merge (`scripts/merge-branch.js`) |
| Agents explore the tree file by file | **generated repo map** that cannot go stale (`scripts/code-map.js`) |
| CRLF/LF noise shows dozens of fake changes | **revert EOL-only diffs** (`scripts/revert-eol.js`) |
| Sessions die at usage limits and lose state | **handoff** file convention ([docs/handoff.md](docs/handoff.md)) |
| "Tests pass" quietly becomes "works in production" | **verification registry** ([docs/verification-registry.md](docs/verification-registry.md)) |

## Quick start

Requires Node ≥ 22 and git. No `npm install`.

```sh
# 1. copy scripts/ into your repo (or add this repo as a submodule) and create a config
cp -r agent-parallel-toolkit/scripts ./scripts
cp agent-parallel-toolkit/agent-toolkit.example.json ./agent-toolkit.json   # edit suites, path rules, worktree dir, map

# 2. use it
node scripts/check.js --list            # suites and modes
node scripts/check.js changed           # what your diff needs, one line per suite
node scripts/worktree.js add login-form # ../<repo>-wt/login-form on feat/login-form, node_modules linked
node scripts/merge-branch.js feat/login-form e2e
node scripts/worktree.js remove login-form --delete-branch   # refuses if work would be lost
node scripts/code-map.js                # docs/MAP.md for agents

# 3. give agents the rules
cp agent-parallel-toolkit/templates/CLAUDE.md ./CLAUDE.md      # or AGENTS.md; fill in the <…> parts
cp agent-parallel-toolkit/templates/agents.md ./docs/agents.md
```

Example output:

```
changed 7 files → unit integ e2e
unit 85/85 ok (6s)
integ 41/42 FAIL (9s)
  ✖ refund keeps the original invoice number
    AssertionError: expected 'INV-2' to equal 'INV-1'
e2e: waiting for a free test slot, position 2 (other agents are testing), this suite takes ~40s
e2e 120/120 ok, queued 35s (77s)
```

## Configuration (`agent-toolkit.json`)

See [`agent-toolkit.example.json`](agent-toolkit.example.json). Sections:

- `suites` — name → `runs: [{ cmd, kind, pool, env, cwd, timeoutSec }]`. `kind`: `node-test` (node:test spec/TAP), `pass-fail`
  (`PASS x` / `FAIL x` lines — make custom runners print these), `exit-code`. `cmd[0] = "node"` uses the current Node.
- `order`, `modes` (`quick`, `full`, your own), `default`.
- `changed` — `rules` (first match wins; `suites: null` = no tests), `extra` (all matches add), `unmatched`, `always`, `base`.
- `queue` — `pools` (`cpu: 1`, `browser: "cpus/4"`), `staleMinutes`, `maxWaitMinutes`. `AGENT_TOOLKIT_NOQUEUE=1` or `--no-queue` disables.
  `AGENT_TOOLKIT_PRIORITY=1` goes first (set by `merge-branch.js`). A run that gets no slot in time is reported as NOT RUN, exit code 3.
  Pools are adaptive: one extra slot opens while the machine is >=45% idle with >=4 GB free (`AGENT_TOOLKIT_ADAPT=0` = fixed size).
- `memo` — off by default. `suites`: `{ "e2e": ["^tests/unit/"] }` = suites that may be skipped, each with the paths that cannot affect it;
  `skipIgnored`, `maxAgeHours`. Do not list suites that gate a deployment. `AGENT_TOOLKIT_MEMO=0` or `CI` disables it.
- `hygiene` — `tmpPrefixes`: extra temp-dir prefixes that `scripts/hygiene.js tmp` may clean (only prefixes your own tests create).
- `worktree` — `dir`, `branchPrefix`, `base`, `links` (linked, not installed), `neverLink`, `reproducible` (git-ignored
  directories cleanup may delete), `minIdleHours`.
- `merge` — `revertEolOnly`, `after` (regeneration steps that may commit listed paths), `tests`.
- `map` — `out`, `sections` (files with line counts), `extract` (regex matches with `file:line`), `bigFile`.

## Playbooks

- [Wave manager](docs/wave-manager.md) — continuous waves: plan → parallel workers in worktrees → merge → test → deploy → next.
- [Worker briefs](docs/worker-brief.md) — what a brief must contain; model by difficulty.
- [Worktree hygiene](docs/worktrees.md) — junctions, caches, cleanup.
- [Test queue](docs/test-queue.md) — queue, terse output, `changed`, test tiers, habits.
- [Token economy](docs/token-economy.md) — output, input, work habits.
- [Handoff](docs/handoff.md), [verification registry](docs/verification-registry.md), [self-healing update pipeline](docs/self-heal-pipeline.md),
  [environment pitfalls](docs/pitfalls.md).

Templates: [`templates/`](templates/) — `CLAUDE.md`, `agents.md`, `brief.md`, `wave-report.md`, `handoff.md`, `verification.md`.

## Development

```sh
node scripts/check.js        # self-tests (node:test, temporary git repos)
node scripts/code-map.js     # regenerate docs/MAP.md after adding files
```

## License

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
