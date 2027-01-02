---
bump: patch
---
When every overlay reconnects at once, the room builds their first snapshot once instead of once per overlay, and a reconnecting overlay no longer reads it twice.

- `server/room-join.ts`: joins within `LIVE_FLUSH_MS` share one tick and serialized snapshot; a state, loot, boss or crown change ends it.
- `src/served/arena-client.ts`: no `GET /api/state` after a reconnect, since every accepted socket gets the full snapshot at once.
