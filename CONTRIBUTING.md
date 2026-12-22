# Contributing

- Keep the scripts dependency-free (Node ≥ 22 standard library only) and cross-platform (Windows + Unix).
- Every script prints a short summary by default; full output only behind `--verbose`.
- Nothing project-specific: anything a user may want to change belongs in `agent-toolkit.json`.
- Run `node scripts/check.js` before opening a PR; add a test for new behaviour (`test/*.test.js`, temporary git repos via `test/helpers.js`).
- Regenerate the map if you add files: `node scripts/code-map.js`.
- By contributing you agree that your contribution is licensed under the Apache License 2.0.
