# Verification registry

Agents build a lot against specs and mocks they never ran against the real system. Without a register, "tests pass" silently becomes
"it works in production".

- One file (`docs/verification.md`) listing every feature built **without** a check on the real system: what was assumed, the risk
  (high = wrong data / lost work / lockout; medium = feature broken, no harm; low = cosmetic), and **how to verify it without personal data**
  (a diagnostic command that prints only field names, codes and counts; writes only on dedicated test records).
- Order the owner's runbook from the safest reads to writes.
- After verification: change the status to "verified (date, result)".
- Workers add entries as part of "done"; code comments can carry a `NOT VERIFIED` marker that points to the entry.

Template: [`templates/verification.md`](../templates/verification.md).
