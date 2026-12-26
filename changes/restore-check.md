---
bump: patch
---
The staging check restores a test channel to a minute earlier and compares its leaderboard and character list.

- `site.config.js`: `restoreTestChannel` names the only channel the test site's dev token may restore
  (`server/developer.ts`). Production has no dev token.
- `tests/staging-check.ts`: the check, left out with `--no-restore`.
