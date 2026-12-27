---
bump: patch
---
The deploy wrapper's `--soak` check and its health waits share one loop. The soak still pins each live version's header on every read, needs 3 matches in a row, and stops after 60 s with the same message.

- `scripts/lib/health.ts`: `healthRead` and `healthStreak` (the one streak loop, with the clock and fetch passed in for tests) and `pinnedReadFailure`, moved out of `scripts/deploy.ts`.
- `scripts/deploy.ts`: `settle` and `healthCommit` are gone; `waitForHealth` and the soak call `healthStreak`.
- `tests/health.test.ts`: the pinned header, the 3-in-a-row rule, the 60 s stop and the soak message.
