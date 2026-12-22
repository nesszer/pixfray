---
bump: minor
page: Fight line
---
A refused `!fight` now waits in line and the challenge goes out by itself when the arena is ready.

- `server/game.ts`: the fight line, joining, leaving and turns.
- `server/channel.ts`, `server/room-bot.ts`: the alarm opens a turn after the result lines and posts the call line.

<!-- page -->
- New: A `!fight` that can't start yet waits in line for 2 minutes and goes out by itself. `!decline` leaves the line.
