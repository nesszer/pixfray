---
bump: patch
---
The commit and push hooks skip a check that already passed on exactly the same files, installed packages and tool versions, in any worktree of the clone. A full pass of a hook, `bun run check`, `bun run check:fast`, `bun run test:unit`, `bun run ci:box` or `bun run check:box` counts. Anything in doubt runs the check, and the secret scan always runs.

- `scripts/lib/pass-record.ts` (new): the key of the files, packages and tools, and one small record per pass in `pixfray-passes/` in the shared git folder. A record is written only when nothing changed during the run, and stops counting after 14 days.
- `scripts/passes.ts` (new): asks for the hooks, and runs a check and records a full pass.
- `.githooks/pre-commit`, `.githooks/pre-push`: ask first, after the secret scan, and say in one line when they skip.
- `scripts/check.ts`, `scripts/check-box.ts`: record a full pass; a sharded, failed or changed-during-the-run one records nothing.
- `package.json`: `check:fast` and `test:unit` go through `scripts/passes.ts`; `check:fast:run` holds the three fast steps.
- `tests/pass-record.test.ts` (new): runs the real hooks in a scratch clone.

One run each on the iMac Pro (36 threads, load average 11 to 28), wall time and CPU time (user and system together). Before is commit e987faf.

- commit, before: 4.1 s wall, 2.5 CPU seconds
- commit, same content already passed: 0.45 s wall, 0.47 CPU seconds
- commit, changed content: 5.3 s wall, 3.7 CPU seconds
- push, before: 18.0 s wall, 190 CPU seconds
- push, same content already passed: 0.57 s wall, 0.60 CPU seconds
- push, changed content that no box has passed: 26 to 28 s wall, 265 to 287 CPU seconds (two runs; without the new hook tests 20 to 22 s and 203 to 206). Run `bun run ci:box` first and the push costs 0.6 CPU seconds.
