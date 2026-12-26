---
bump: patch
---
Owner actions need a sign-in that Twitch approved again.

- `server/auth.ts`: a session gets `verifiedAt` only when the sign-in asked Twitch to force approval (`fresh=1` or sign-up), sealed in the OAuth state; the 10-minute check reads it, so an ordinary sign-in no longer passes.
- `server/sign-up.ts`: the held sign-up carries that flag into the session it starts.
