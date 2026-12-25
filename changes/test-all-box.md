---
bump: patch
---
`bun run test:all:box` runs the whole browser and end-to-end suite except `tests/ui.ts` on cloud boxes, one job per box, at most eight at once, so this machine stays free. It prints one summary and fails when a test fails or a box could not run. `node scripts/test-all.ts <name>...` runs only the named tests.

- `scripts/test-box.ts`: the box runner, the per-job output tails, the summary and the exit code.
- `scripts/lib/test-box.ts`: the job list, the remote command for each job, the verdict and the summary text.
- `scripts/lib/check-box.ts`: `BOX_PRELUDE`, the box setup moved out of `scripts/check-box.ts`.
- `scripts/check-box.ts`: builds its remote command from `BOX_PRELUDE`; behaviour unchanged.
- `scripts/test-all.ts`: named tests (`node scripts/test-all.ts <name>...`) and one shared server start.
- `package.json`: the `test:all:box` script.
- `AGENTS.md`, `docs/DEVELOPMENT.md`: the box command.
