---
bump: patch
---
A full room now drops a socket from the busiest network first, so one network's sockets can't push out a streamer's overlay. Protected overlay sockets are still never dropped.

- `server/channel.ts`: when a room is full, `upgrade()` closes the oldest unprotected socket of the network with the most unprotected sockets (new `spareSocket`; networks with 4 or fewer count alike), preferring a socket that did not ask for `role=overlay`. Each socket records `overlay` in its attachment; older attachments without it count as not asked.
- `docs/CONTRACTS.md`: the `/api/live` row describes the new drop order.
