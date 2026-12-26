---
bump: patch
---
New Twitch subscriptions for chat and channel point rewards use the private webhook address. A subscription already on the
old address keeps working; it moves when its channel reconnects chat or its reward is set up again.

- `server/eventsub.ts`: `connectChat` creates on the private address and keeps an enabled subscription on either address, one at a time.
- `server/points.ts`: `createReward` subscribes on the private address.
- `docs/CONTRACTS.md`, `docs/TWITCH_SETUP.md`: the two addresses and which one new subscriptions use.
