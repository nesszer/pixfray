---
bump: patch
---

Removes two test score listings that no test, script or doc reads.

- `tests/fixtures/rig/app-scores.json`, `tests/fixtures/rig/tap-scores.json`: deleted (34,330 bytes). They were one-off outputs of `scripts/rig-score.ts`; the rig pictures, masks, `expect.json` and `scores.json` stay.
