---
bump: patch
---
Three fixes to the chat boss, found in review before it shipped.

- `server/room-boss.ts`: no boss comes, by itself or with `!boss`, while duels are paused; nobody could have joined it.
- `src/served/overlay-fx.ts`: the "Off" boss sounds also silence the hit, knockout, miss, chime and coin sounds the boss fight plays.
- `src/served/overlay-boss.ts`: in a round with more than 12 attackers, the rest also swing and land at their own time.
