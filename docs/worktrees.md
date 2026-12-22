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
1. finds every link/junction inside the worktree (without descending into links),
2. removes the links themselves (`unlink`/`rmdir`, never recursive),
3. only then runs `git worktree remove --force`,
4. checks that every former link target still exists and warns otherwise.

If you clean up by hand: `cmd /c rmdir <worktree>\node_modules` (Windows) or `rm <worktree>/node_modules` (Unix — no `-r`) **first**.

## Never link caches

Do not link `.cache` or other directories with downloaded binaries (browsers, toolchains). Instead let the code that needs them resolve
the main checkout's copy (e.g. "if not found here, look in `../../<repo>/.cache`"). `worktree.neverLink` refuses such names.

## Housekeeping

- `worktree.js list` — name, branch, commits ahead of base, dirty flag.
- `worktree.js prune` — dry run listing worktrees whose branch has nothing left to merge; `--yes` removes them safely.
- Agents read and write only inside their own worktree, with absolute paths.
