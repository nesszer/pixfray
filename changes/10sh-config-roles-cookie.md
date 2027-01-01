---
bump: patch
---
Hardening from the round-5 hunt: a channel moderator can no longer change economy, rank, loot or price config keys (or roll back config), the old-cookie migration only runs on page requests (so anonymous API requests with an old-name cookie no longer pay an AuthStore read each), and an owner-off channel still serves its public crown board.

- `server/config-roles.ts`: broadcaster/owner-only config key list and `restrictedConfigKeys`.
- `server/room-routes.ts`: mod `config` patches touching restricted keys and mod `rollbackConfig` answer 403 `broadcaster_only`; `server/developer.ts` owner dev settings pass `actorRole:"owner"`.
- `server/auth.ts`: `migrateSessionCookie` only runs for page paths.
- `server/worker.ts`: `heldOpen` includes `crown`.
- `docs/CONTRACTS.md`: config/rollback rows and cookie migration note.
