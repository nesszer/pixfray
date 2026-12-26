---
bump: patch
---
A channel that is turned off while PixFray's bot is joining its chat during sign-in no longer stays connected. Sign-in checks the channel again after the join: if it is now paused or removed, chat is disconnected and sign-in reports the bot as not joined. If that second check can't be read, the join is kept and one warning is logged.

- `server/sign-in-chat.ts`: `join()` re-reads the channel record after a successful connect (`stillOn`) and disconnects through a new `disconnect` hook.
- `server/worker.ts`: wires `disconnect` to the `disconnectChat` chat action, the same one the admin Disconnect button uses.
- `tests/sign-in-chat.test.ts`: tests for off before, during and after the connect, off then on again during the connect, a removed channel, an unreadable re-check, and a normal sign-in's store reads.
- `docs/CONTRACTS.md`: the `/auth/login?channel=x&connect=bot` row describes the re-check.
