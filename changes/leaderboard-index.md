---
bump: patch
---
The leaderboard order now has an index. `server/ranklog.ts` creates `profiles_rank` (elo desc, wins desc, username case-insensitive) when a channel room wakes, so the top-100 read (`!ranks`, `/api/leaderboard`, the `/play/` picker) walks the index instead of sorting every profile. Rows and order are unchanged, ties included. `tests/leaderboard-index.test.ts` checks the query plan and the order. If the one-time index build is refused, the room logs it, starts anyway and tries again on its next start.
