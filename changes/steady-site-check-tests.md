---
bump: patch
---
The timing tests of the staging check no longer fail when the machine is busy.

- `tests/staging-check-speed.test.ts`: the full run is held to the edge's own limit of 20 requests in 10 s, not to the pacer's 18, because a busy machine can deliver two windows' sends together. The pacer's 18 is still tested on a fake clock in `tests/site-check.test.ts`. The `--wait` case runs on a 2x clock, not 5x.
