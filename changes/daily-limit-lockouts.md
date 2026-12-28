---
bump: patch
page: Turning PixFray off always works
---

The daily totals no longer lock people out of what they need most.

- `server/ratelimit.ts`: past 1000 admin changes a broadcaster can still turn PixFray off 10 times and on 5 times that day.
- `server/auth.ts`: past 50 sign-ins the site owner and the reconnect links get 10 more sign-ins that day.
- `Retry-After` follows the day that was counted, every sign-in refusal is logged, and a refusal moves no old cookie.

<!-- page -->
- Fixed: a streamer who made a very large number of changes in one day can still turn PixFray off and reconnect Twitch.
