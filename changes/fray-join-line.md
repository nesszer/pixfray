---
bump: minor
page: Join the fray
---
`!fray` and its timed reminder now invite people to the site instead of listing commands.

- `server/replies.ts`: `chatHelpText` names the asker and depends on whether they have a fighter; the new `chatReminderText` is the timed line.
- `server/room-bot.ts`, `server/channel.ts`: pass the asker's fighter, and whether duels are on.

<!-- page -->
- Changed: `!fray` now answers you by name with a link to make your fighter, or to the one you have. The timed reminder is shorter too.
