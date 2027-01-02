---
bump: patch
---
Two daily funnel counters on `/api/dev/stats`, to tell whether new chatters try to join and stop, or never try:

- `server/room-bot.ts`: `fray_reply` counts each `!fray` help reply the bot sends to chat (not the timed reminder, not `!fray on/off/debug`, not a reply held back by the 30 s cap).
- `server/room-routes.ts`: `new_chatter_fighter` counts each first-time fighter saved by a chatter whose sentry row is on their first stream (`streams_seen` 1).
- `docs/CONTRACTS.md`: both counters listed under `/api/dev/stats`.
- `tests/channel-bot.test.ts`: covers both counters and the cases they leave out.
