---
bump: patch
---
The `/play/` picker and `!top` read only the fighters they show, so a channel's leaderboard is no longer built and sent in full for every picker load.

- `server/room-routes.ts`: the room's `/leaderboard` takes `?top=N` and returns the first N ranked rows. It reads only N rows, or the usual 100 when a duel result is still hidden or an unranked fighter is among the N.
- `server/room-leaderboard.ts` (new): the board itself, moved out of `room-routes.ts` so that file stays under its size guard.
- `server/worker.ts`: the picker asks each room for `/leaderboard?top=3`.
- `server/room-bot.ts`: `!top` asks for the first five rows.
