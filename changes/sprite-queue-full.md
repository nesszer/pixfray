---
bump: patch
---
A viewer's sprite upload refused because the review list is full no longer deletes the viewer's earlier sprite. The queue is now checked before anything is written, so the refused send keeps a waiting or rejected sprite as it was.

- `server/sprites.ts`: the `POST /sprites` transaction checks the queue (other viewers' waiting sprites only) before it deletes the viewer's own waiting or rejected sprite.
- `tests/channel-shop.test.ts`: a refused send keeps a rejected sprite; a waiting sprite is replaced while the queue is full; a rejected sprite is replaced while the queue has room.
- `docs/CONTRACTS.md`: the `queue_full` rule for sprites.
