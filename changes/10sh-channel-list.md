---
bump: patch
---
Fixes channel records going missing once more than 500 were stored. The channel cap count, the channel lookup for chat, backups and the owner's channel list could skip real channels past the 500th record.

Sign-ups that need the owner's review are capped at about 500 waiting at once, and one that isn't approved within 30 days is dropped, so its streamer can sign up again. While about 500 wait, a new sign-up that needs review is refused with "PixFray is full right now". Sign-ups already waiting, and sign-ups that need no review, are unaffected.

- `server/auth.ts`: `AuthStore.list` returns every live `channel:` row; the 500-row cut is gone.
- `server/channels.ts`: `MAX_WAITING = 500`, `REVIEW_MS` (30 days); a new failing sign-up is refused `full` when about that many wait (sign-ups finishing at the same moment can pass it).
- `docs/CONTRACTS.md`: the cap and the waiting limit.
