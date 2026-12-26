---
bump: patch
---
Makes the release tools answer faster and adds `rollout check --soak <seconds>`, so a soak no longer needs a hand-written sleep.

- `rollout status`: each `bunx cf` start reuses compiled code (`NODE_COMPILE_CACHE`, `scripts/lib/cf.ts`). Staging median of 5 runs with one live version: 5460 ms before, 4368 ms after. During a split the versions are also read at the same time; that part was not timed on staging.
- `rollout check`: the smoke tests and the error log query run at the same time, and its `cf` calls use the same compile cache. Staging median of 5 runs with one live version: 13627 ms before, 5316 ms after.
- `rollout check --soak <seconds>` (0 to 3600): waits until the newest deployment has served that long, and until each live version answers health with its commit (60 s limit per version). It exits 1 on that timeout or when the newest deployment changes during the wait.
- `rollout start`, `step` and `status` print one more hint line during a split: the `rollout check --soak <seconds>` command.
- `scripts/logs.ts`: `--limit` (up to 2000) is read in one call, `--errors` makes one query instead of two, and the `cf` call uses the same compile cache. Staging median of 5 runs: `--mode test` 3798 ms before, 1982 ms after; `--mode test --errors --hours 72` 6584 ms before, 2848 ms after; `--mode test --errors --hours 1` 3765 ms before, 1871 ms after.
- A log answer that is missing, unreadable or unfinished now exits 1. It never reads as no errors.
