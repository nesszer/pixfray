---
bump: patch
---
Unused code was removed from the mod, fighter and sign-up pages with no change in behaviour.

- `src/dashboard.ts`, `src/dashboard/`: an event nothing listened to, a stored leaderboard copy nothing read, and checks for states that can't happen removed.
- `src/admin.ts`, `src/admin/`: an unused export and checks for missing fields the reply parser already requires removed.
- `src/setup.ts`, `src/start.ts`: fallbacks for page parts that are always there removed.
- Comments that named the wrong server file corrected.
