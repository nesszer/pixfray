---
bump: patch
---
An offline channel's room no longer wakes for its reminder or its automatic loot drop. While Twitch says the channel is offline and no OBS overlay is open, both timers are parked and the room does not wake for them. A chat command, an overlay connecting, `/dev-live` or the hourly chat check starts them again. Twitch sends us no going-live signal, so a stream that starts can wait up to one hour for its first reminder or drop. Open loot windows still close and owed summaries still go out.

- `server/room-parking.ts`: the parking rules and the unpark and park checks.
- `server/channel.ts`: the `parked` column, skipping parked timers in the alarm, and the wake and park calls.
- `server/room-bot.ts`: the debug status line and the loot close line show a parked timer as waiting for the stream.
- `server/room-routes.ts`: `POST /dev-live` wakes a parked room.
