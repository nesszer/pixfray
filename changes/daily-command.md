---
bump: minor
page: Daily command
---
`!daily` replaces `!checkin` in chat and current setup instructions. Rewards still count once per live stream, not per calendar day; points, streaks and offline test mode are unchanged.

- `!checkin` executes the same action once and prefixes the normal reply with "!checkin is now !daily."; links stay last.
- Existing saved custom `!checkin` commands keep precedence. Both words are reserved against new custom commands.
- Test-site fake chat accepts both words and keeps the reward JSON fields.

<!-- page -->
- Changed: Type `!daily` for your once-per-live-stream upgrade point. `!checkin` still works and reminds you of the new name; using both never grants another reward.
