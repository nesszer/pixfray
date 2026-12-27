---
bump: patch
---
Behind-the-scenes cleanup in the server; behaviour is unchanged.

- `server/`: removes the `SEND_HEADER` alias, the `DUELS_PER_DAY` and `parseRoomDevLive` re-exports, the `chatReminderText` alias,
  the unused exports, the unused `boostText` copy in `pets.ts`, the `now` argument of `resetWaitMs` and the duplicate integer checks.
