---
bump: minor
page: Weekly crown
---
A weekly race gives regulars a reason to fight again: ranked duels score crown points, and last week's winner wears a
crown on stream for the whole next week.

- `server/crown.ts`: points per duel (3 for a win, 1 for a loss, a pair's first 3 fights a day), the week (Monday 00:00
  UTC), places, last week's winner and the once-a-week chat line. New tables `crown_points` and `crown_said`.
- `server/room-economy.ts`: `settleDuels` pays the dollars and scores the crown; both places that finish duels call it.
- `server/replies.ts`: the crown part of the result line, of `!daily` and the new-week line.
- `crownOut` admin action and a form on the mod page: a mod takes a fighter out of the race or puts them back (table
  `crown_out`).
- `GET /api/crown/:channel`, and `crown.championId` in the snapshot.
- `src/served/crown.ts`: the crown and its glow, worn on the head in place of a hat.

<!-- page -->
- New: A crown race every week. A ranked win is 3 crown points and a loss is 1, and only the first 3 fights a day
  between the same two people count.
- New: Last week's winner wears a glowing crown and a CHAMPION tag on stream all week.
- New: The Ranks tab shows this week's race, and `!daily` tells you your place and who to fight next.
- New: Mods can take someone out of the crown race on the mod page, without touching their fighter.
- Changed: The race starts over every Monday. Your Elo, dollars, pets and items stay.
