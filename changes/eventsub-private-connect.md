---
bump: patch
---
New Twitch subscriptions for chat and channel point rewards use the private webhook address. A subscription already on the
old address keeps working; it moves when its channel reconnects chat or its reward is set up again.

- `server/eventsub.ts`: `connectChat` creates on the private address and keeps an enabled subscription on either address, one at a time.
- `server/points.ts`: `createReward` subscribes on the private address.
- `server/eventsub.ts`: a Twitch answer without a subscription list, or none within 5 seconds, reads "unknown" in diagnostics
  instead of 0 or a page that never loads, and the hourly check no longer takes such an answer for a lost chat connection.
- `server/private-path.ts`: masks the private webhook address in error reports and in what `scripts/logs.ts` prints.
- `docs/CONTRACTS.md`, `docs/TWITCH_SETUP.md`: the two addresses and which one new subscriptions use.
