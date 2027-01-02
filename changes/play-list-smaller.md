---
bump: patch
---
The `/play/` channel picker no longer downloads every built-in character's animation frames.

- `server/catalog.ts`: `/api/picker` sends built-in characters as `{id, url}`; a channel's own uploaded looks stay whole.
- `src/dashboard/thumb.ts`: a built-in tile whose ready picture fails reads the full character list, then draws live.
