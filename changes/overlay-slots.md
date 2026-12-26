---
bump: patch
---
A full room no longer lets one network push out another's sockets, and a crowded network no longer loops its own tabs out of the room. A streamer's protected overlay sockets are still never dropped.

- `server/channel.ts` and `server/room-shared.ts`: when a room holds 200 open sockets (a closing one does not count), a joiner that is not a protected overlay is refused with 503 unless it can displace a socket. A `role=overlay` joiner first replaces an ordinary socket of its own network that did not ask for `role=overlay`. Otherwise a joiner whose network would hold more than 4 unprotected sockets is refused when no other network has more than it would hold; anything else closes the oldest unprotected socket of the busiest network (`joinerSpare`, `spareSocket`). Rejoining settles while some network has more than 4 sockets; in a full room of only small networks (4 or fewer) each join still replaces someone.
- A protected overlay always gets in. It closes the oldest ordinary tab of its own network, then its own network's unprotected overlay sockets; only when its network has neither does it close another network's tab (the usual pick).
- `docs/CONTRACTS.md`: the `/api/live` row describes the new rule.
