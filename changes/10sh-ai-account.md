---
bump: patch
---
One account can't use more than 6 AI redraws a day across all channels. Before, each channel allowed 3 per viewer, so one
account could drain the shared site cap of 250 a day.

- `server/ratelimit.ts`: `AI_ACCOUNT_PER_DAY` (6) and `accountAiLimit`; `siteAiLimit` and the new one share `aiDailyLimit`, which fails closed (503 `ai_unavailable`).
- `server/sprites.ts`: `redraw` counts the account after the room's take and before the site; a refusal at either gives the room's take back. The account's count stays when the site refuses, because both restart at 00:00 UTC.
- `src/sprite-maker.ts`: the `ai_account_limit` reason shows its text.
- `docs/CONTRACTS.md`: the redraw errors, the counters and the ratelimit module.
- Tests: `tests/worker.test.ts`.
