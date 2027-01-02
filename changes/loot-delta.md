---
bump: patch
---
During a busy loot drop, each `!loot` now sends overlays only the new prize instead of the whole list again.

- `server/room-bot.ts`, `server/channel.ts`, `server/overlay-key.ts`: a live socket that asks with `loot=delta` gets the grabs since the last push, marked `delta:true`. The open, the close and the first push after the room slept carry the full list, as do snapshots. Older overlays still get the full list each time.
- `src/served/arena-client.ts`, `src/served/overlay-loot.ts`: the overlay asks for it and adds the new grabs to the ones it has.
