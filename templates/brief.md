# Brief: <package name>

**Goal** (owner's words): "<quote>"
Done when: <observable outcome>.

**Where**: worktree `<absolute path>`, branch `feat/<name>`. Read and write only there. Do not push, merge, deploy or remove worktrees.

**Scope**: may change `<dirs/files>`. Must not touch `<shared core, generated files, other packages>` — if you need a change there,
describe it in the report.

**Already decided**:
- <names, defaults, data shapes, owner decisions>
- Read first: `docs/MAP.md`, `<doc for this module>`, `<entry file>`.

**Constraints**: <security rules>, no real external calls (use `<mock>`), no personal data in output, <migration number / ids assigned to you>.

**Tests**: while working `node scripts/check.js <suite>` in the background; at the end `node scripts/check.js changed --no-browser` once. No `full`: the merger runs the wide suites.
Commit on your branch when green.

**Report** (≤ 15 lines): done · not verified (also add to `docs/verification.md`) · tests in one line · decisions for the owner.
No file lists, no story.
