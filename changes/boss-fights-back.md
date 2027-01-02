---
bump: minor
page: The boss fights back
---
The chat boss hits back, and one `!hit` keeps a fighter attacking until the fight ends.

- `server/boss.ts`, `server/room-boss.ts`, `server/channel.ts`: a combat round every 4 seconds from the room's alarm. Every standing fighter attacks, then the boss knocks out a quarter of them every 2nd round, every round under 30% health. Each fighter's totals live in one `boss_fight` row, so a round costs one row write. Boss health is now 220 for each of the last fight's hitters, scaled to the fight's length.
- `src/served/overlay-boss-strike.ts`: fighters run up and swing, and each boss winds up and strikes with its own attack animation, knockouts and a red rage look.
- `src/served/boss-sound-styles.ts`, `src/admin/rules.ts`: the Boss sounds pick on the Rules tab (`bossSounds`: classic, deep, arcade, soft, off), and `bosssounds=` in the overlay link.

<!-- page -->
- Changed: On the channel that has the chat boss, type `!hit` once and your fighter keeps attacking by itself.
- New: The chat boss hits back. It can knock your fighter out for a few seconds, and it strikes more often when its health is low.
