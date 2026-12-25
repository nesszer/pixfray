---
bump: patch
---
The overlay asks the server for saved fighters less often while its live connection is up. A viewer who is on stage and not in the server's active list is asked for once, then again after 15 minutes, instead of every minute. Viewers who chat are only asked when their saved look is more than 15 minutes old. When the connection drops, the overlay goes back to the old timings. Deleting a custom pet that someone wears now refreshes that fighter on stream straight away.

- `src/served/look-queue.ts`: the saved-look queue, moved out of `overlay-sync.ts`, with socket-aware freshness and retry.
- `src/served/overlay-sync.ts`: reports socket open and close to the queue and asks again for on-stage viewers each minute.
- `server/pets.ts`, `server/room-routes.ts`: a pet delete sends an overlay looks push when a fighter wore that pet.
