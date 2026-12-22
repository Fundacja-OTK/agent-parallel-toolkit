# Self-healing update pipeline (design)

For projects that depend on an external system that changes without notice (a third-party admin UI, an undocumented API).

```
scheduled watcher ──► detects drift (fingerprint of forms / routes / response shapes, no values)
        │
        ▼
one tracking issue per stream (label), deduplicated; a section appended per change
        │
        ▼
agent workflow (CI) ──► branch agent/<stream>, one PR per stream, decision log in the PR body
        │                 ├─ fallback 1: a cheaper hosted model writes an analysis comment (no code changes)
        │                 └─ fallback 2: a deterministic script writes manual instructions
        ▼
human review ──► merge ──► deploy by the owner (the agent never has deploy secrets)
```

## Safety model

- Triggers: the schedule on `main`, or a label / comment by a user on an explicit allowlist **and** with write access. Issues opened by
  outsiders never trigger the agent.
- The agent job receives only the model credential. No deploy, cloud or production credentials exist in that job.
- Minimal `permissions:` per job; actions pinned to full commit SHAs; `persist-credentials: false` on checkout.
- Rate limits: one start per issue per 24 h and a daily cap; runs queue (`concurrency`, no cancel).
- Drift reports contain structure (field names, counts), never values — they end up in issues.
- Continue the open PR (rebase on `main`) instead of opening a new one per change.
