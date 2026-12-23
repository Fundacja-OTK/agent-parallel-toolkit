# Worktree hygiene (Windows and Unix)

`scripts/worktree.js` implements everything below.

## Layout

- One package = branch `feat/<name>` = worktree `<repo>-wt/<name>` created from the current `main`.
- Heavy directories that are identical across worktrees (`node_modules`) are **linked** from the main checkout instead of installed:
  a directory junction on Windows (no admin rights needed), a symlink elsewhere. Workers do not run `npm install` in their worktree.

## The deletion trap

On Windows, `git worktree remove --force` and several "rm -rf" implementations follow directory junctions and delete the **target**.
Removing a worktree that links `node_modules` can wipe the main repo's `node_modules`; removing one that links a browser cache can wipe the
downloaded browsers that every e2e run depends on.

`worktree.js remove`:
0. refuses if anything would be lost (next section),
1. finds every link/junction inside the worktree (without descending into links),
2. removes the links themselves (`unlink`/`rmdir`, never recursive),
3. only then runs `git worktree remove` (`--force` only with an explicit `--discard`),
4. checks that every former link target still exists and warns otherwise.

If you clean up by hand: `cmd /c rmdir <worktree>\node_modules` (Windows) or `rm <worktree>/node_modules` (Unix — no `-r`) **first**.

## Cleanup that cannot eat work

An automatic cleanup once removed dozens of worktrees that people and agents still needed. "Merged and clean" is not enough:

- **Allowlist, not blocklist**: only direct children of `worktree.dir`. A release checkout next to the repo is also a worktree and may also be merged.
- **Git-ignored files are invisible to `git status`, and `git worktree remove` deletes them without a warning**: notes, local config, credentials.
  Only directories listed in `worktree.reproducible` (default `node_modules`) may go.
- **A failed git command is not an empty result.** A broken index makes `git status` print nothing; that must mean "keep".
- **Fresh activity**: newest modification time of any file, not of the directory or the last commit. Use `git --no-optional-locks`, otherwise
  the check itself refreshes the index and looks like activity (or hides it).
- Also keep: files hidden with `assume-unchanged` / `skip-worktree`, a merge or rebase in progress, locked worktrees, unknown links.
- Judge again immediately before removing; report first, delete only with an explicit flag.
- Test cleanup scripts only on temporary repositories.
- In temp directories delete only names your own tests create. `scoped_dir*` or `puppeteer_dev_*` belong to any browser on the machine.

## Never link caches

Do not link `.cache` or other directories with downloaded binaries (browsers, toolchains). Instead let the code that needs them resolve
the main checkout's copy (e.g. "if not found here, look in `../../<repo>/.cache`"). `worktree.neverLink` refuses such names.

## Housekeeping

- `worktree.js list` — name, branch, commits ahead of base, dirty flag.
- `worktree.js prune` — dry run listing worktrees that are finished by the rules above, and why the others stay; `--yes` removes them.
- `hygiene.js wt` / `tmp` — the same as a short report, plus temp dirs of dead test runs; `<section> --apply` cleans.
- Agents read and write only inside their own worktree, with absolute paths.
