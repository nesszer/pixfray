---
bump: patch
---
The mod page's admin view no longer ships the 50 saved config blobs on every open; the Rules History section fetches them on demand.

- `server/room-routes.ts`, `server/worker.ts`: `GET /api/admin/:channel` returns history metadata only; `?history=1` returns the config versions.
- `src/admin/rules.ts`, `src/parse.ts`: History loads its configs once when the section is shown and refetches when the version list changes, with loading and error states.
