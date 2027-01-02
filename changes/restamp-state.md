---
bump: patch
---
Faster cached `/api/state` answers on big channels: the cached snapshot's `serverNow` is replaced in place instead of parsing and stringifying the whole body.

- `server/edge-cache.ts`: `restampState` reads the cached text once and rewrites only the numeric `serverNow` when the body is a JSON object.
