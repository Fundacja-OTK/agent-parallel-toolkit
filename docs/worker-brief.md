# Writing worker briefs

The brief is the only context a worker has. Every missing fact costs a round of exploration; every pasted file costs tokens twice.

## Must have

- **Goal in the owner's words** (quote them) + the outcome you will check.
- **Worktree and branch**: absolute path; "read and write only here".
- **File scope**: files/dirs it may change, and what it must not touch (shared core, generated files, other packages' files).
- **Already decided**: names, defaults, data shapes, decisions the owner made. Point to files to read instead of summarising them.
- **Constraints**: security rules, no real external calls in tests, no personal data in output.
- **Tests**: the narrow suite of its own files, in the background; at most `check.js changed --no-browser` once at the end. Never `full`:
  the merger runs the wide suites.
- **Report format and limit**: ≤ 15 lines — done / not verified / tests in one line / decisions for the owner. No file lists (they are in
  `git diff --stat`), no story of how it got there.

## Model by difficulty

| Work | Model tier |
|---|---|
| mechanical: ports, moving text, simple lists, tests following an existing pattern, docs | cheaper / faster |
| design, money, permissions, security, external integrations, a whole user flow | strongest |

## Anti-patterns

- "Explore the repo and figure out X" — give the map file and the entry points.
- Two workers with overlapping files "because they'll be careful".
- Asking the worker to merge, push or deploy.
- Re-running the full suite repeatedly without code changes.

Template: [`templates/brief.md`](../templates/brief.md).
