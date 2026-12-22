---
bump: minor
page: More time to accept
---
A challenge now waits 60 s for an answer by default, up from 30 s.

- `server/model.ts`: `challengeTimeoutMs` defaults to 60000.
- `server/game.ts` `normalizeGameState`: a channel still at 30 s moves to 60 s once (`challengeTimeoutSchema` 2). Any
  other value stays, and a mod can set 30 s again afterwards.

<!-- page -->
- Changed: Viewers have 60 s to answer a `!fight` challenge, up from 30 s. Mods can change it under Rules.
