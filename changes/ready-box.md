---
bump: patch
---
Rerunning one page test on a box (`bun run test:ui:box <line>`) takes about 3 s instead of 18 s, because the dev server stays on between runs.

- `scripts/ui-ready.ts`: starts the server, or uses the last one again, then runs the tests.
- `scripts/lib/ready-server.ts`: any edit the server could serve or run gives a new server; edits to tests and docs don't.
- `scripts/lib/ui-box.ts`: a line run no longer builds the site, which `tests/ui.ts` never reads. `UI_LINES` is gone.
