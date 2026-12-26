---
bump: patch
---
The bot account's Twitch line allowance is shared by every channel it talks in. Before each line goes to Twitch, the
Worker now takes a slot from that shared budget (18 lines per 30 s), so one busy channel can't use up the lines
other channels need. A line over the budget is not sent and shows as a dropped reply. Quiet channels see no change.
Channels where the bot is a moderator get a bigger share of the budget (up to 75 lines, then 95 as the hard stop),
because Twitch lets a moderator post more often.

- `server/bot-lines.ts`: the budget's decision and its saved 30 s window.
- `server/auth.ts`: `AuthStore.botLine`, the budget's named object `bot-lines`.
- `server/eventsub.ts`: `sendChatMessage` takes a slot before each post; `bot_busy` drop text.
- `server/room-bot.ts`, `server/channel.ts`: room results and reminders go through `sendAsBot`, marked as system lines.
