---
bump: patch
---
Makes the release tools answer faster and adds `rollout check --soak <seconds>`, so a soak no longer needs a hand-written sleep.

- `rollout status`: the live versions are read at the same time. Staging median of 5 runs: 5460 ms before, 4368 ms after.
- `rollout check`: the smoke tests and the error log query run at the same time. Staging median of 5 runs: 13627 ms before, 5316 ms after.
- `rollout check --soak <seconds>` (0 to 3600): waits until the newest deployment has served that long, and until each live version answers health with its commit (60 s limit per version). It exits 1 on that timeout or when the newest deployment changes during the wait.
- `scripts/logs.ts`: `--limit` (up to 2000) is read in one call. Staging median of 5 runs: default 4231 ms before, 2466 ms after; `--errors --hours 72` 6903 ms before, 3131 ms after; `--errors --hours 1` 3876 ms before, 1893 ms after.
- A log answer that is missing, unreadable or unfinished now exits 1. It never reads as no errors.
