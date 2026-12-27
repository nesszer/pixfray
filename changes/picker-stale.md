---
bump: patch
---
The `/play/` channel list answers at once from its stored copy while a new one is made behind it.

- `server/edge-cache.ts`: `edgeCached` takes `stale`. A copy past its time but younger than `stale` goes out at once and
  one refresh per isolate runs behind it; a failed refresh is logged and keeps the old copy without extending it.
- `server/worker.ts`: `/api/picker` uses it for 2 minutes, and no longer keeps its answer for a minute in the isolate, so a
  refresh always asks the rooms.
- `docs/CONTRACTS.md`: a channel that was turned off can stay listed for at most 5 minutes (it was 4.5).
