---
bump: patch
---

`bun run check`, `bun run check:box` and `bun run ci:box` run their steps side by side. `bun run check` runs its steps at once
through scripts/check.ts and prints one line per step. `ci:box` splits the check over three boxes that run at the same time,
with the build, the audit and the secret scan beside them.

- scripts/check.ts (new): runs the check:fast steps and the unit tests in parallel. `--shard=i/n` runs one shard of the unit tests.
- package.json: `check` runs scripts/check.ts.
- scripts/lib/check-box.ts: the box command for each of the three parts, and the side-by-side shell lines. The box setup no longer runs `git add` and reuses a pinned Bun it already has. A failed part names its exit, or says it never finished.
- scripts/check-box.ts: starts the three boxes and the secret scan at once, stops if the files change before every box has them, and names the commit it started on.
- docs/DEVELOPMENT.md, docs/CONTRACTS.md: say the checks run side by side.
- tests/check-box-parts.test.ts (new): one failed part among side-by-side parts fails the run; a change while the boxes run stops it and names the commit it started on.
- tests/check-box.test.ts, tests/faster-box.test.ts: drop git's GIT_* variables first, so a run from a git hook cannot write into the real repo.

Times for `bun run ci:box` (wall clock, 3 runs each). Before is commit 2125f51, after is this change:

- before: 17.5 s, 17.6 s, 16.1 s
- after: 7.7 s, 7.1 s, 6.8 s

The median went from 17.5 s to 7.1 s, about 2.5x faster. The 2x goal was reached, the 4x aim was not. With PARTS 1 the median is 11.0 s, with PARTS 2 it is 9.1 s, and with PARTS 3 it is 7.1 s, so PARTS stays 3. From the start of the command to the first box's start line took 4.9 s, 1.6 s and 1.4 s in three runs (median 1.6 s). That covers box start, upload and our short setup, and it is the only part the box tool could speed up. The rest is our own checks: the slowest is the first box's share of the unit tests, 4.9 to 5.4 s.

`bun run test:all:box` runs the suite on 6 boxes at once, not 8. Only the job whose tests read the build output builds.

- scripts/test-all.ts: TestSpec has `noBuild`. e2e-local, smoke, dev-ui, arena-browser and encode-failures set it, since they need only `cf dev`. Named mode runs both `cf build` steps only when a named test has no `noBuild`. The header says so.
- scripts/lib/test-box.ts: the 6 jobs (e2e-local; dev-ui and arena-browser; encode-failures; smoke; build-versions, upload-workerd, overlay-gpu-restart and shaders; check). Each job deletes `.cloudflare/output` before it starts. The summary name column is wider.
- docs/DEVELOPMENT.md: the `test:all:box` paragraph says 6 jobs and which job builds, and the names list has `encode-failures`.

Times for `bun run test:all:box` (wall clock, 3 runs each). Before is commit 2125f51, after is this change:

- before: 93 s, 88 s, 88 s
- after: 87 s, 85 s, 83 s

After, run 2 per job: check 14 s, build job 30 s, smoke 40 s, dev-ui and arena-browser 65 s, encode-failures 66 s, e2e-local 84 s.

The run now waits for e2e-local. e2e-local waits for real duel cooldowns and a 10 s inactivity cancel, then takes its page pictures, so the run is as slow as that test. Box start and upload belong to the box tool, and only that tool can make them faster; for ci:box they took 1.4 to 4.9 s with our setup, and they were not timed apart for this suite. The 2x goal was not reached (about 1.05x). Only splitting e2e-local can cut the wall time further.

Follow-ups, not done here: after PR #239 lands, split e2e-local into its game part (about 52 s) and its page pictures, which need the duel's saved result because the leaderboard must show alice_e2e. Also run tests/encode-failures.ts with reduced motion, measured at 56 s before and 28 s after.

