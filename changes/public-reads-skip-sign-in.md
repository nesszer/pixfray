---
bump: patch
---
A signed-in public read of a channel that is on no longer looks the signed-in person up: the answer is the same for everyone, so the Worker asks AuthStore for nothing. A paused channel still checks who asks, and the owner's answer on a channel that is on is stored in the colo's cache like anyone's.

- `server/request-auth.ts`: `isPublicRead` decides which GETs are public (state, live, looks, catalog, pets, the public leaderboard, the shop list, one picture).
- `server/worker.ts`: `handle()` answers `/api/devtools/`, `/api/channels` and `/api/picker` before the session is read, and skips the session for a public read of a channel that is on. `ownAdmin` moved to `server/own-admin.ts`.
- `server/edge-cache.ts`: `pictureCached` takes `share` (false for the dev token and while the site owner has the channel off) instead of `owner` and `dev`.
- `server/own-admin.ts`: `ownAdmin`, moved from `server/worker.ts`; it now reads through one `requestReads` call.
- `server/auth.ts`: a comment names the new file.

Per signed-in public read: 1 AuthStore request before, 0 after when the channel state is kept. The fighter page's 8 requests become 3. A paused channel on a cold isolate makes one more request.
