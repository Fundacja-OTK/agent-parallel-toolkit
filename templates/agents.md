# Parallel agents (main session and subagents)

<!-- Copy to docs/agents.md. Complements CLAUDE.md: here only how to work in parallel without stalls and collisions. -->

## Roles
- **Main session** (strongest model): splits work into disjoint packages, writes briefs, merges, deploys, talks to the owner.
  Does not do work it can delegate; does not delegate what is a few commands.
- **Package lead**: design, decisions, write paths, security and final review stay with it. May spawn its own sub-workers on disjoint files
  and checks each result.
- **Model by difficulty**: mechanical → cheaper; design, money, permissions, external integrations, whole-flow UX → strongest.

## Worktrees
- One package = one branch `feat/<name>` = one worktree (`node scripts/worktree.js add <name>`) from current `main`.
- `node_modules` is linked from the main repo; do not install in a worktree. Never link `.cache`.
- A worker reads and writes only in its worktree (absolute paths). It does not push, deploy, merge or remove worktrees.
- The brief lists the file scope. Two packages never edit the same file; a needed change to someone else's file goes into the report.
- Files almost every package touches (<generated copies, docs/MAP.md, registries, migration numbers>) are regenerated at merge
  (`merge.after` in `agent-toolkit.json`) or assigned in the brief.

## Machine resources
- Tests only through `node scripts/check.js …` (machine-wide queue). "waiting for a free test slot" is normal.
- Don't wait idle: run tests in the background and continue (next file, docs, reviewing your diff).
- Authors: narrowest suite of their own files; `check.js changed --no-browser` once at the end; never `full`; no reruns without a code change.
- `NOT RUN` (exit 3) is not a pass. `AGENT_TOOLKIT_PRIORITY=1` is only for the merger.
- Other heavy work (installs, builds, data generation): one at a time per agent; no deploy during your own e2e run.

## Tokens
- Brief: goal in the owner's words, file scope, decided facts, constraints, report limit. Point to files instead of summarising.
- Read the map and fragments, not whole large files; trim command output.
- Report ≤ 15 lines. New owner requirement for a running package → message that worker, not a new agent on the same files.

## Merging and deploying (main session or wave manager)
- The merger never waits for subagents of its own: it takes the next ready branch, or returns one with a comment.
- Small and priority packages first; after each merge the narrow suites; before a release `full`.
- A harness warning about a worker's actions = review that branch's diff before merging.
- After merging: `node scripts/worktree.js remove <name> --delete-branch`, update the HANDOFF.

## Data
- No personal data in tool output: learn data shapes from diagnostics returning labels/counts or samples anonymised server-side
  (letters → x, digits → 9). Treat human-entered data as dirty (robust parser, no guessing).
- Workers make no real external calls or writes; tests use mocks. Not verified → `docs/verification.md`.
