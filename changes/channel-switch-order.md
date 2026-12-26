---
bump: patch
---
Turning a channel off or on now keeps the right result when two changes arrive together: the site owner's change always
saves, and a streamer's change is checked again if the channel changed in between.

- `server/auth.ts`: `AuthStore.write` takes the value the caller read and answers 409 when it is no longer the live one.
- `server/channels.ts`: `setPaused` (streamer) and `signUp` save that way; three tries, then 409 `changed`.
- `tests/channel-switch.test.ts`: overlapping changes by the owner, the streamer and a second sign-up.
