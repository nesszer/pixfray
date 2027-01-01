---
bump: patch
---
On-demand `!drop` loot drops opened by a moderator are capped at 10 per channel per UTC day (broadcaster not limited; automatic drops not counted), so a mod can no longer mint unlimited dollars and loot items through repeated `!drop` + `!loot` and bypass the mod gift limit.

- `server/loot.ts`: `MOD_DROPS_PER_DAY` and `modDropGate` (check/count in `loot_manual` by UTC day).
- `server/room-bot.ts`: `!drop` checks/counts for a moderator; `openLootDrop` records a mod drop only once its window opens.
- `server/channel.ts`: `loot_manual` table.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: cap documented.
