---
bump: patch
---
The owner's Twitch login can end up on another account. When `OWNER_TWITCH_ID` is set and the owner's login now belongs to a different Twitch account, sign-in no longer fails for everyone. Viewers, mods and new streamers still sign in, the stored owner record is left as it was, and the new holder of the old login gets no owner powers. Connecting an account that needs the owner still refuses with an owner configuration error.

- `server/auth.ts`: the Twitch callback skips writing the `owner:` record on a mismatch and logs one warning line.
