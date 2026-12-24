---
bump: patch
---
The production smoke test no longer fails when runs back to back reach the edge rate limit.

- `scripts/lib/prod-check.ts`: `readOnlyGet` waits out an HTML 403 or 429 and asks again, at most twice, as the staging check does. The Worker's own JSON refusals still count as answers.
- `tests/prod-check.ts`: an edge-cache repeat read that isn't a 200 is reported with its status, not as a missing cache hit.
