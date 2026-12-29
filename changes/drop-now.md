---
bump: minor
page: Drops on demand
---
A broadcaster's or mod's `!drop` opens a loot drop at once. It used to be refused for 5 minutes after any drop, automatic ones included. It also no longer costs the channel its automatic drop: one that falls due while a manual drop is open now comes about 15 seconds after it closes, where it used to be skipped for a whole interval.

One drop is still open at a time, and none opens while the stream is offline.

- `server/room-bot.ts`: the wait is gone from `openLootDrop`, and `postLootOpen` moves an automatic drop behind an open one.
- `lootDropWaitMin` is retired: dropped from saved configs, skipped in old versions, gone from the Rules tab.

<!-- page -->
- Changed: Mods and streamers can start a loot drop with `!drop` whenever the stream is live, with no wait after the last one.
- Fixed: A mod's `!drop` no longer makes the next automatic drop go missing.
- Removed: The "Wait between mod !drops" setting on the Rules tab.
