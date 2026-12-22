---
bump: patch
---
`bun run check` takes about half the time, and the automatic cutout in the sprite maker is faster with the same masks.

- `package.json`: `check:fast` and `typecheck` run format, lint, the five `tsc` programs and `strict-check.ts` side by
  side (`bun run --parallel`). `scripts/strict-check.ts` asks `tsc` about its programs at once too.
- `src/autosprite.ts`: `d3` no longer uses `Math.hypot`, and `Flow` keeps its edges in typed arrays and stops a search
  once it reaches the sink.
- `scripts/lib/cutout-threads.ts`: the pinned cutout score is computed on four threads.
- `tests/short-waits.ts`: `channel.test.ts` no longer sits through the full waits between chat lines; the test of the
  one-second gap still does.
