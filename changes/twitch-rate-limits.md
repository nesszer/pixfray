---
bump: patch
---
Twitch rate limits are now respected. When Twitch says the app's request budget is spent, bot replies stop retrying, and moderator checks wait for the reset time.

- `server/eventsub.ts`: a bot chat reply still retries a 429 twice, but stops at once when Twitch says the app's budget is spent (`Ratelimit-Remaining: 0`) and the reset is more than 2 seconds away.
- `server/access.ts`: after a 429 on a moderator lookup, the isolate makes no new lookups for that channel until the reset (60 seconds at most, 5 seconds with no header). Cached answers and the owner and broadcaster checks are unchanged.
- `server/twitch-limit.ts`: reads the `Ratelimit-Reset` header into a wait time.
