---
bump: patch
---
A built-in channel's sign-up now checks the Twitch id, not only the name. If a built-in streamer renamed and someone else
took the old name, that person's sign-up replaced the channel's stored Twitch token, so their own moderators could run
the channel and the real ones lost access.

- `server/channels.ts`: `signUp` answers `taken` for a built-in channel unless the account has its `builtinChannelIds` id,
  as it already did for signed-up channels.
- `tests/built-in-sign-up.test.ts`: the newcomer is refused and nothing stored changes; the real streamer still signs up.
