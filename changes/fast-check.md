---
bump: patch
---
The automatic cutout in the sprite maker takes about half the time, with the same masks and sprite art on the test
pictures, and two test files and one check script finish sooner.

- `src/autosprite.ts`: `d3` no longer uses `Math.hypot`, and `Flow` keeps its edges in typed arrays and stops a search
  once it reaches the sink.
- `tests/autosprite-same.test.ts`: fixed synthetic pictures keep the masks and sprite art stored from before the change.
- `scripts/lib/cutout-threads.ts`: the pinned cutout score is computed on four threads.
- `tests/short-waits.ts`: `channel.test.ts` no longer sits through the full waits between chat lines; the test of the
  one-second gap still does.
- `scripts/strict-check.ts`: asks `tsc` about its five programs at once.
