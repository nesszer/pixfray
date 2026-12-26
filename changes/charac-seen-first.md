---
bump: patch
---
`!charac approve @name` approves only a picture a mod has opened on the mod page's Characters tab. If the viewer
replaced it since, chat asks the mod to open the new one first. Reject, remove and the mod page work as before.

- `server/sprites.ts`: `viewer_sprites.seen`, set when a mod loads the picture by id; `reviewSprite` takes `seenOnly`.
- `server/room-bot.ts`: `!charac` passes it and answers with where to look.
- `tests/charac-swap.test.ts`: a swap, a delete and resend, the list and own preview, reject and the page's approve.
