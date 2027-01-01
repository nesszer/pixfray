---
bump: patch
---
Small hardening fixes: the overlay keeps platform channel keys instead of stripping them to a Twitch login (so a `kick:` channel will show its own state and chat), `siteOrigin` ignores inherited object keys, and the sign-in and owner dev routes canonicalize `?channel=` with `parseChannelKey`.

- `src/served/text.ts`, `src/served/arena-client.ts`, `src/served/overlay-stage.ts`: `channelKey` validates Twitch logins and `kick:` keys; the overlay uses the canonical key.
- `server/hosts.ts`: `siteOrigin` uses `Object.hasOwn` before reading `channelOrigins`.
- `server/auth.ts`, `server/developer.ts`: canonicalize channel input on `/auth/login` and `/api/dev` routes.
- `docs/CONTRACTS.md`: updated route rows and the `pauseChannel` note.
