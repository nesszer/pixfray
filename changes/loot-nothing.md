---
bump: minor
page: Loot drops
---
`!loot` can now find nothing: 25% of rolls by default, taken out of the $3-8 band so the better prizes keep their odds.

- `server/loot.ts`: `lootNothingPct` (0 to 100, default 25), the `nothing` roll outcome and its chat line ("opened the chest and found... nothing!"). The closing line doesn't name empty rolls, and says so when every roll was empty.
- `server/room-bot.ts`, `src/served/overlay-loot.ts`: an empty roll reaches the overlay as the prize `nothing`: the chest opens, a moth flutters to the viewer's fighter and "Nothing!" shows over them.
- `server/model.ts`, `server/config-roles.ts`, `src/admin/rules.ts`: the broadcaster-only setting, shown under Loot drops on the Rules tab.
- `tests/loot.test.ts`, `tests/channel-loot.test.ts`: the nothing band, its cap under streamer luck, the config range, and a nothing roll end to end.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: the setting and the updated odds.

<!-- page -->
- New: `!loot` can come up empty, and a moth flies out of the chest on stream (25% by default; the chance is under Loot drops on the Rules tab).
