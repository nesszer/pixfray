---
bump: patch
---

`bun run check:changed` is a quick check after an edit: about 2 s instead of 15 s for a page file, on the same machine.

- `scripts/check-changed.ts`: runs every `check:fast:run` step on the whole repo side by side, plus the unit tests the edited files can change. A config, a deleted or renamed file, no edit or no git runs `bun run check`.
- `scripts/lib/changed-tests.ts`: picks the tests by import graph. A test that opens files runs every time unless its entry in `OPENS`, guarded by a hash, lists what it opens.
- `docs/DEVELOPMENT.md`: when to use the quick check and when the full one.
