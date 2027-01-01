---
bump: patch
---
`GET /api/profile/:channel/others` answers repeated requests from a short per-viewer cache, so one signed-in account can't spend the shared Durable Object request quota by polling it; the cache clears on a profile save or channel change.

- `server/profile-elsewhere.ts`: 60 s per-viewer cache of the found looks, filtered per requested channel.
- `server/channels.ts`: channel generation counter bumped by `forgetChannel`.
- `server/worker.ts`: clears the viewer's cache after a profile save.
