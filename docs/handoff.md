# Handoff: surviving session limits

Sessions end abruptly (usage limits, crashes, context compaction). Agents cannot see how close they are to a limit, so the state must
always be recoverable from a file.

- Keep a **HANDOFF section at the top of the plan file** (e.g. `.plan/<project>.md`, git-ignored if it contains internal notes).
- Update it after every stage: commit, merge, deploy, start/finish of a worker.
- Contents: where things are (branches, worktrees, deploy state), what is done, what each running worker is doing (branch, brief summary),
  next steps in order, open owner decisions.
- When a limit warning appears or the owner mentions it: write the full handoff immediately.
- A new session starts by reading the handoff, `git worktree list` and `git log --oneline -10`.

Template: [`templates/handoff.md`](../templates/handoff.md).
