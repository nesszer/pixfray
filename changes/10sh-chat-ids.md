---
bump: patch
---
Chat and Channel Points events from an account other than the one a channel is set up with are dropped.

After a Twitch login moves to another account, that account's events could land in the old channel's room. Each event's
`broadcaster_user_id` is now compared with the channel's known id (the built-in id, or the `id` on its signed-up record)
before it reaches a room. A mismatch answers 204 and is logged once per channel per isolate. A channel with no known id
routes as before, and a renamed streamer who signed in again keeps working.

- `server/eventsub.ts`: `fromOtherAccount` runs before the chat and redemption routing.
- `server/channels.ts`: `channelOwnerId` reads the same cached record as `channelState`, so the check adds no store read.
- `server/worker.ts`: wires `channelOwnerId` into the EventSub deps.
