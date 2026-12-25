---
bump: patch
---
An evicted viewer no longer returns in about half a second and pushes out another viewer. When the room is full (close code 1013), the page waits 30 to 60 s before reconnecting, doubling that wait on each repeat up to 150 s. The wait is reset once a connection has stayed open for 60 s. Ordinary drops still reconnect at once, and the watchdog does not cut a room-full wait short.

- `src/served/room-full.ts`: the room-full close code, the 60 s reset, and the wait rule.
- `src/served/arena-client.ts`: the room-full wait in the reconnect path, and the reset on a long-open socket.
- `src/admin/state.ts`: the same wait for the mod page's live connection, and turning PixFray back on during a wait drops the pending retry.
- `tests/arena-client.test.ts`: waits for repeated 1013 closes, the streak reset, the watchdog, and the 1006 path.
- `tests/picks.test.ts`: the mod page's waits, and one connection at a time.
- `docs/CONTRACTS.md`: the `/api/live` row states the client wait.
