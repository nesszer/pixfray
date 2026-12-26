---
bump: patch
---
Sign-in now uses a cookie with the `__Host-` prefix, like the session cookie. A sign-in that was already under way when this ships gets the "Restart sign-in" message; starting it again fixes it.

- `server/auth.ts`: `OAUTH_COOKIE` (`__Host-mini_oauth`) replaces `mini_oauth` for the sign-in state; the callback reads only the new name.
- `docs/CONTRACTS.md`: §2 names the new cookie.
