---
bump: patch
---
The owner page shows how far new sign-ups get: sign-up page opened, signed in with Twitch, channel turned on, overlay
connected, first duel finished.

- `server/setup-steps.ts`: page opens and new sign-ins are anonymous totals per day, kept 31 days; each room keeps the
  time of its first overlay and its first finished duel. Counting starts with this release.
- New `GET /api/dev/signups`; `GET /api/dev/progress` also answers `firstOverlayAt` and `firstDuelAt`.
