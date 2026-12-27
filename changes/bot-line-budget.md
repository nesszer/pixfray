---
bump: patch
---
The bot account's Twitch line allowance is shared by every channel it talks in. Before each line goes to Twitch, the
Worker now takes a slot from that shared budget (18 lines per 30 s), so one busy channel can't use up the lines
other channels need. A line over the budget is not sent and shows as a dropped reply. Quiet channels see no change.
For 30 s after the budget's object starts, 5 of the 18 lines count as already sent, so a restart can't break the limit.
Channels where the bot is a moderator, the broadcaster or a VIP get a bigger share of the budget: while the shared
total is under 75 lines per 30 s they always get their reply, from 75 they get up to 3 lines each, and nothing once
the total reaches 95, because Twitch lets a moderator post more often.

- `server/bot-lines.ts`: the budget's decision and its saved 30 s window.
- `server/auth.ts`: `AuthStore.botLine` and `AuthStore.botModerated`, the budget's named object `bot-lines`.
- `server/eventsub.ts`: `sendChatMessage` takes a slot before each post; `bot_busy` drop text; each chat line reports its channel's moderator status.
- `server/room-bot.ts`, `server/channel.ts`: room results and reminders go through `sendAsBot`, marked as system lines.
