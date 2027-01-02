---
bump: patch
---
Chat bosses handle repeat `!hit`, raid joins and big payouts in fewer SQL statements.

- `server/room-boss.ts`: one membership read per line, one `json_set` write per join, one batch save and one batch payout at settle.
- `server/channel.ts`: bot lines that are not commands skip the second word match and hit check.
