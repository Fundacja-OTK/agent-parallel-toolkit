# Verification registry — what was never checked against the real system

Built against specs, mocks or documentation, **without** a run on the real system. Mock tests only confirm our assumption.
Rule: verify without personal data (diagnostics print field names, codes, counts; writes only on test records). After checking, set the
status to "verified (date, result)".

Risk: high = wrong data / lost work / lockout; medium = feature broken, no harm; low = cosmetic.

## Owner runbook (safest first)
1. `<read-only diagnostic>` — <what it shows>
2. `<dry-run write probe>` — then with `--confirm` on a test record

## Items

| Feature | Assumption | Risk | How to verify | Status |
|---|---|---|---|---|
| <feature> | <what we assumed> | high | `<command>` | not verified |
