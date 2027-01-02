---
bump: patch
---
Live snapshots to overlays and open pages now send only what changed: changed or new players, removed player ids and
events newer than the last frame. The first frame on connect, reconnects and `/api/state` stay full.

- `server/channel.ts`: `flushLive` sends a delta frame to sockets that asked for `?delta=1`, keeping the full frame for older sockets; the room keeps the last sent per-player JSON and event id.
- `src/served/arena-client.ts`, `src/served/overlay-sync.ts`: the client asks for `delta=1` and merges delta frames into the player list instead of rebuilding it.
- `server/overlay-key.ts`, `server/room-routes.ts`: `delta=1` is passed through the Worker to the room.
- `docs/CONTRACTS.md`: section 3 documents the delta frame.
