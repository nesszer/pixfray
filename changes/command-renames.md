---
bump: minor
page: Command names
---
The bot's command names match what the site advertises, with old names kept as hints or retirement notices.

- `server/replies.ts`, `server/room-bot.ts`: `!new` replaces `!changelog` (legacy hint "!changelog is now !new. "); `!top` moves to the legacy hints ("Use !ranks instead of !top. ") and still runs `!ranks` once.
- `!pet`, `!stats`, `!look` and `!elo` are retired: they answer one notice line ("!elo is retired. Use !ranks for the leaderboard.", "!<word> is retired. See your fighter on <link>") with no old output, with or without a target. Pets, boosts, Elo, upgrades and the fighter page are unchanged.
- Legacy words keep their existing custom-command precedence and stay reserved; retired names stay free, and existing custom rows with those names still win. Retired notices share the ordinary reply cap and obey bot-off and subscription checks.
- `server/room-routes.ts`: fake chat drops the `!pet` quick path and gives the same hints and notices.
- `!daily` replaces `!checkin` in chat and current setup instructions. Rewards still count once per live stream, not per calendar day; points, streaks and offline test mode are unchanged.
- `!checkin` executes the same action once and prefixes the normal reply with "!checkin is now !daily."; links stay last.
- Existing saved custom `!checkin` commands keep precedence. Both daily words are reserved against new custom commands.
- Test-site fake chat accepts both daily words and keeps the reward JSON fields.
- Help, reminders, pages and docs advertise only current commands.

<!-- page -->
- New: Type `!new` for the newest PixFray release and changelog link.
- New: Type `!daily` for your once-per-live-stream upgrade point.
- Changed: `!changelog` still works with a rename hint; `!top` still shows the leaderboard with a hint to use `!ranks`.
- Changed: `!checkin` still works and reminds you of the new name; using both never grants another reward.
- Removed: `!pet`, `!stats`, `!look` and `!elo` chat replies now answer one notice pointing to your fighter page or `!ranks`; the features stay on the site.
