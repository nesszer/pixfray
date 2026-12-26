---
bump: patch
---
`bun run test:ui:box` runs all of `tests/ui.ts` on 7 cloud boxes in about 3 minutes, so it no longer holds this machine's browser turn. It compares the tests the boxes report with the full list and fails when one is missing, ran twice or was not reported. `bun run test:ui:box <line>` and `node tests/ui.ts <line>` run only the test at that source line, and a failing test prints that command.

The suite failed on a box because a box has no GPU and no mouse. With two pages at once the second click of a purchase came after the 6 s confirm window, so nothing was bought: boxes run one page at a time. One frame can take 2 s there, so three tests get a longer fake answer or a still 3D stage on Linux, and the tile test scrolls back to a tile that was never drawn.

- `scripts/ui-box.ts`: starts the boxes, prints the last lines of a failing shard, the summary and the rerun commands.
- `scripts/lib/ui-box.ts`: the shards, the line choice, the remote command, the coverage check and the summary text.
- `tests/ui.ts`: runs all tests, a shard (`UI_SHARD`) or lines (arguments, `UI_LINES`); the timing fixes for Linux.
- `tests/ui-box.test.ts`, `tests/ui-box-flow.test.ts`: tests of the pure parts and of the launcher with a fake box.
- `package.json`: the `test:ui:box` script.
- `AGENTS.md`, `DESIGN.md`, `docs/DEVELOPMENT.md`: the box command.
