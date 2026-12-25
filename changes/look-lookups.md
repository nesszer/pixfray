---
bump: patch
---
The overlay asks the server for saved fighters less often while its live connection is up. With the connection up, a viewer who chats is asked for only when they have no saved look or a stale one, not because their look is older than 15 minutes. One shared refresh every 15 minutes asks for all on-stage viewers the server doesn't list, and a socket reconnect refreshes everyone at once. When the connection drops, the overlay goes back to the old timings. Deleting a custom pet that someone wears now refreshes that fighter on stream straight away.

- `src/served/look-queue.ts`: the saved-look queue, moved out of `overlay-sync.ts`, with socket-aware freshness and retry.
- `src/served/overlay-sync.ts`: reports socket open and close to the queue and asks again for on-stage viewers each minute.
- `server/pets.ts`, `server/room-routes.ts`: a pet delete sends an overlay looks push when a fighter wore that pet.
