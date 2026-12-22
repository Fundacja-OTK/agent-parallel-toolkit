# Environment pitfalls seen in practice

- **Backslashes in heredocs / `sed` under Git Bash on Windows**: `\s`, `\d` silently become `s`, `d` in some quoting paths. Regex bugs
  shipped to production this way. Edit code containing `\` with a file-editing tool, not `sed` or `node - <<EOF`.
- **Junction deletion** (see [worktrees.md](worktrees.md)): unlink before `git worktree remove --force`.
- **Line endings**: generators on Windows rewrite files with CRLF; revert EOL-only diffs (`revert-eol.js`) and add `.gitattributes`.
- **Generated files in many branches**: regenerate at merge (`merge.after`) and mark them `merge=ours` in `.gitattributes`
  (`git config merge.ours.driver true`), instead of resolving conflicts by hand.
- **Ad blockers**: CSS classes / ids containing `ad`, `ads`, `banner`, `sponsor`, `promo` get hidden in users' browsers.
- **`node --test <dir>`**: recent Node versions treat positional arguments as globs; use `"test/*.test.js"` instead of `test/`.
- **Windows `.cmd` shims** (`npm`, `npx`) cannot be spawned without a shell; `check.js` handles it.
