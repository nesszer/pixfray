---
bump: patch
---
The production smoke test runs its checks side by side and prints them in a fixed order, and it waits for a new
changelog page instead of failing at once.

- `scripts/lib/site-check.ts`: new. Ordered printing, the edge request pacer, the build wait and the seconds flag.
- `scripts/lib/prod-check.ts`: `--wait` and `--page-wait` flags; `readOnlyGet` takes a pace function.
- `tests/prod-check.ts`: checks run together, `--wait` runs first and the changelog page is re-read for up to 180 s.
- `tests/site-check.test.ts`: new, covers the helpers with a fake clock.
- `tests/fast-clock.ts`: new, runs a check script and the fake site on a faster clock in the tests.
- `tests/site-check-wait.test.ts`: new, covers a page that stays wrong, wrong health, a page with no version and a wait that runs out.
- `tests/prod-check.ts`, `tests/staging-check.ts`: each waiting read opens a new connection, because Node on a Mac stalls about 2 s on a reused idle plain http one.
- `docs/LIVE_FIX.md`: the new flags and the timing of the checks.
- `docs/CONTRACTS.md`: the new flags in the test:prod list and bullet.

- `scripts/lib/site-check.ts`: `orderedChecks` takes an optional skip test, so a SKIP line can be printed.
- `scripts/lib/staging-check.ts`: `--wait [seconds]` and `--expect-commit <sha>` flags.
- `tests/staging-check.ts`: read-only checks run together in a fixed print order, paced to 18 counted requests per 10.5 s, the fixed 1.5 s wait is gone, the socket close waits 500 ms, and `--wait` waits for the build first.
- `tests/site-check.test.ts`: `parseFlags` cases for `--wait` and `--expect-commit`.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the new flags and the timing.
- Before (box, from evidence): full staging about 21.2 s, 32 counted requests, 1 blocked; `--no-chat` about 4.7 s; prod about 1.1 s.
- After (box, two runs each): full about 12.8 s, 31 counted, 0 blocked, peak 18 in 10 s; --no-chat about 0.8 s; prod about 0.3 s; old-page 20 s case exits 0 after about 21.9 s.
