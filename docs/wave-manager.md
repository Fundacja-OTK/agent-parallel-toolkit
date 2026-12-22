# Wave manager: continuous parallel waves

One strong "manager" session keeps many cheaper workers busy without them colliding.

```
plan wave ─► brief N workers (disjoint files, own worktrees) ─► workers run in parallel
    ▲                                                                   │
    │                                                                   ▼
 update handoff ◄─ deploy ◄─ test (changed / targeted) ◄─ merge one branch at a time
```

## Roles

| Role | Model | Does | Does not |
|---|---|---|---|
| **Owner** (human) | — | goals, decisions that are irreversible / security / money | merging, babysitting |
| **Main session** | strongest | talks to the owner, decides focus, reads wave reports | implementation it can delegate |
| **Wave manager** (optional, a subagent of the main session) | strong | splits the wave into packages, writes briefs, merges, deploys, plans the next wave | edit feature code itself |
| **Package lead** | by difficulty | design + implementation of one package in one worktree; may spawn its own sub-workers on disjoint files | push, deploy, merge, remove worktrees |

Keep the conversation with the owner short: decisions, focus, one report per wave. Merging and deploying happen in a subagent so their
output never reaches the main context.

## A wave

1. **Plan** — pick 4–10 packages. A package = one branch = one worktree = a disjoint set of files. Small and high-priority first.
   Shared files that almost every package touches (generated copies, the repo map, registries, migration numbers) are *not* edited by
   workers: they are regenerated at merge time, or the manager assigns them in the brief (e.g. "your migration number is 0042").
2. **Brief** — use [`templates/brief.md`](../templates/brief.md). State the goal in the owner's words, the file scope, what is already decided,
   constraints, the test suites to run, the report limit.
3. **Run** — workers start in parallel (`scripts/worktree.js add <name>` each). They test through `scripts/check.js` (machine-wide queue)
   in the background and keep working while tests wait.
4. **Merge** — one branch at a time: `node scripts/merge-branch.js feat/<name> <suites>`. Conflicts print as hunks only. Regenerated files
   are committed by the script. Review the diff of any branch the harness flagged (e.g. it pulled in foreign code).
5. **Test + deploy** — the narrow suites after each merge, the wide set (`full`) before a release. Deploy with a terse script (≤ 8 lines of output).
6. **Clean up** — `scripts/worktree.js remove <name> --delete-branch` (unlinks junctions first). Update the handoff file.
7. **Next wave** — the manager writes the next plan from: open items in the plan file, "not verified" items, decisions the owner made.
   Stop only when the owner pauses or every remaining item needs an owner decision.

## Rules that save the most time

- New requirement for a running package → message that worker; do not start a second agent on the same files.
- A worker that needs to change a file outside its scope describes the change in its report instead.
- Never run a deploy while your own e2e tests run against the same checkout.
- Decide small UX / default questions yourself, write the decision into the plan and report it; ask only about irreversible or security matters.
