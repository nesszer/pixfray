---
bump: patch
---
The mod page starts its three sign-in and access reads together, and concurrent moderator checks share one Twitch lookup.

- `src/admin.ts`: start `/api/session`, `/api/access` and `/api/admin` together in `init()` and hand the prefetched admin answer to `load()`.
- `server/access.ts`: run the hourly token validation beside the moderator lookup when the token has `moderation:read`, and share one in-flight lookup per user and channel.
- `server/broadcaster.ts`: share one in-flight validation and renewal per channel so concurrent checks make one Twitch call and save one token.
