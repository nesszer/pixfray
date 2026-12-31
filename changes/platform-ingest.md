---
bump: patch
---
First slice of the opt-in Open Ingest / Local Bridge Webhook: streamers can forward `!` chat commands from YouTube, TikTok, Rumble or a local bridge into their existing PixFray room through a per-channel signed HTTPS webhook, with synchronous reply lines in the JSON and no Twitch behavior change.

- `server/ingest.ts`: sealed per-channel bridge secrets under `ingest:<channelKey>` (issue/rotate/read/clear), HMAC-SHA256 verification over `<timestamp>.<raw body>` with ±5 minute skew, payload validation and platform-prefixed user ids, per-isolate `messageId` dedupe, non-`!` line drop, and `POST /api/ingest/:channel` handling.
- `server/local-chat.ts`, `server/room-routes.ts`: shared local chat path for `/dev-chat` and the new Worker-only `POST /ingest-chat` room route, returning bot replies synchronously without posting to Twitch.
- `server/worker.ts`: ingest route before session/CSRF gates, and admin action `ingestSecret` (broadcaster or owner only) returning the secret once with its webhook URL.
- `server/auth.ts`: AuthStore allows the ~20-year expiry for `ingest:` records.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: routes, admin action, storage record and a Local bridge setup section with request/signature examples and limits.
