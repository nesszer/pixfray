---
bump: patch
---
Removes options and fields in the overlay code that nothing uses, and adds the first tests of the overlay's own Twitch chat reader. Viewers and streamers see no change.

- `src/served/chat.ts`: messages no longer carry `timestamp`, moderation events `duration`, or status events `channel` and `retryInMs`; no code read them. The three handlers are required, as its one caller passes them.
- `src/served/atlas.ts`: `planAtlas` loses its unused column option, and `uploadBody` requires the atlas its caller always sends.
- `src/served/overlay-loot.ts`: `lootDebug` loses its unused clock argument.
- `tests/served-chat.test.ts` (new): messages, moderation events, status events, reconnecting and PING.
