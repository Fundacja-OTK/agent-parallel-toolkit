# Instructions for agents

<!-- Copy to your repo root (CLAUDE.md / AGENTS.md) and fill in the <…> parts. Keep it short: every line is read on every session. -->

- Parallel work (worktrees, file scope, test queue, briefs, merging): `docs/agents.md` — read before delegating and before working as a subagent.
- Repo map: `docs/MAP.md` (generated: `node scripts/code-map.js`) — read before exploring code.
- Verification registry (what was never checked against the real system, and how to check it without personal data): `docs/verification.md`.
- Plan and status: `<.plan/project.md>` (HANDOFF section at the top) — update after every stage.

## Tools (save tokens)

- Tests: the narrow suite while working; `node scripts/check.js changed --no-browser` once at the end (suites picked from `git diff`); browser suites and `full` are run by whoever merges.
  One line per suite; `--verbose` only when needed. Run tests **in the background** and keep working; never rerun without a code change.
- Only run tests through `check.js` — it holds a machine-wide queue shared by every agent on this computer.
- Merge: `node scripts/merge-branch.js <branch> [suites]` (conflicts as hunks only, never pushes).
- Worktrees: `node scripts/worktree.js add|remove|list|prune` — never delete a worktree by hand (junctions).
- Large files (> 500 lines): `grep -n` + read a range, not the whole file.
- A new tool that can print a lot needs a terse mode.

## Users

- <Who uses the product. Two audiences at once is common: a simple default for non-technical users, advanced options hidden but reachable.>

## Security (part of "done")

- The server decides: permissions and validation server-side; every new action explicitly allow-listed; hiding a button is not protection.
- Input: allowlist of fields, types, lengths, item limits; reject unknown fields. Creating writes carry an idempotency id. Destructive
  operations: admin only + confirmation.
- Output: untrusted text via `textContent` / a sanitizer, never raw `innerHTML`; strict CSP.
- Secrets and personal data never in the repo, logs, error messages, tool output or commit messages. Diagnostics print IDs and counts.
- Tests are offline; real external calls only in explicit, budgeted probes.

## Subagents

- Model by difficulty (mechanical → cheaper). Brief = goal in the owner's words, file scope, decided facts, constraints, report limit.
- Report ≤ 15 lines: done / not verified / tests in one line / decisions for the owner. No file lists, no story.
- A worker does not push, deploy, merge or remove worktrees.
