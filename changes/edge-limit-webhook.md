---
bump: patch
---
The edge rate limit now counts the old webhook address `/api/eventsub` like every other API path; Twitch posts to the
private address instead. The docs and the site checks' pacing say so.

- `docs/CONTRACTS.md`: what the edge rule covers.
- `scripts/lib/site-check.ts`: `edgeCounted` counts `/api/eventsub`.
