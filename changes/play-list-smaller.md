---
bump: patch
---
The `/play/` channel picker no longer downloads every built-in character's animation frames.

- `server/catalog.ts`: `/api/picker` sends built-in characters as `{id, url}`; a channel's own uploaded looks stay whole.
