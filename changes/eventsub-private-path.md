---
bump: patch
---
Twitch can now call a second, private webhook address that the Worker accepts next to the old one. The owner's
diagnostics page shows that address and counts the chat and reward subscriptions still on the old one.

- `server/eventsub.ts`, `server/worker.ts`: the private address `/api/eventsub/<32 hex>`; other paths under `/api/eventsub/` are 404.
- `server/developer.ts`: `eventsub` in `GET /api/dev/diagnostics`.
