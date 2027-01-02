---
bump: patch
---
A fighter's first chat command no longer waits for Twitch to look up the account's age, and a duel rarely waits for the live check.

- `server/room-routes.ts`, `server/room-bot.ts`: saving a profile starts the account-age lookup behind the answer; a command that comes while it runs waits for that same lookup, so a new account still can't roll or earn.
- `server/room-economy.ts`: a fresh cached answer (less than 60 s old) is used as is; a duel uses a "live" answer up to 5 minutes old at once and refreshes it behind the command. An offline answer past its minute, a live answer over 5 minutes old and every other live check still wait.
