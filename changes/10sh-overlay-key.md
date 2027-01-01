---
bump: patch
---
Protected OBS overlay slots now require the channel's unguessable overlay key: the admin view creates and returns it, the copied OBS link carries it as `/o/<channel>/<key>`, and the Worker passes `trusted=1` to the room only when it matches. Old `/o/<channel>` links keep working as ordinary overlay sockets.

- `server/overlay-key.ts`: lazy `overlaykey:<channel>` read/create and constant-time live-path check.
- `server/worker.ts`, `server/room-routes.ts`, `server/channel.ts`: trusted flag gates protected overlay slots.
- `src/obs-link.ts`, `src/setup.ts`, `src/served/*`: carry the key into the copied link and overlay socket.
- `public/_redirects`, `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: short link rule and docs.
