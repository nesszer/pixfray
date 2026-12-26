---
bump: patch
---
A broadcaster's renewed Twitch token is now saved before it is checked. When Twitch failed that check, the renewed token was dropped; if Twitch had also retired the old refresh token, mod sign-ins and channel points stopped until the broadcaster connected again.

- `server/auth.ts`: `renew` saves the token itself, so `validate` keeps it as `helix` already did.
- `tests/token-renew.test.ts`: a failed or dropped check after a renewal keeps the new token.
