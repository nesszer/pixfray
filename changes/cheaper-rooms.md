---
bump: patch
---
Rooms do less work for the same answers, which leaves more of the free daily limits.

- `server/edge-cache.ts`, `server/worker.ts`: a public character picture is kept 60 seconds in the colo's cache, so repeat views don't wake the room. A removed picture can still be answered there for up to 60 seconds.
- `server/sentry.ts`: a counted chat line reads a fixed few rows, not one for every stream on record.
