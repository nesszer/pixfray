---
bump: patch
---
Small hardening fixes from the round-3 hunt: a made-up `oldName` can no longer bypass the 50 custom-command cap, the bridge quick `!give`/`!pay` path uses the same bot-target refusal as Twitch chat, a bridge line no longer marks `dev_chat` (so a later real Twitch reconnect does not drop a pending duel result), and a dev-token catalog/picker read is not stored in the colo cache.

- `server/room-bot.ts`: count only a real rename as freeing a command slot; one exported `botTargetRefusal` used by both chat paths.
- `server/local-chat.ts`: refuse bot-target gifts, and stop writing `dev_chat` for bridge lines.
- `server/worker.ts`: catalog/picker cache store honors `share`/dev-token.
- `docs/CONTRACTS.md`: write limits include `/api/sprite` and `/api/sprites`.
