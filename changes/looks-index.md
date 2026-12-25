---
bump: patch
---
The overlay's look lookup (`GET /looks`) now finds each login through the case-insensitive profile index instead of scanning every profile in the channel. Same answers, same keys and same masking of hidden duels.

- `server/room-routes.ts`: the `/looks` query filters on `username COLLATE NOCASE` instead of `lower(username)`, so `profiles_username_ci` is used.
- `tests/looks-index.test.ts`: the query plan must use the index, and logins match in any letter case.
