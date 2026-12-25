---
bump: patch
---
Saving a fighter with a built-in character asks the channel's room once instead of twice. The Worker used to read the room's own character list on every save, though a built-in character wins over it. Per such save: 2 room requests before, 1 after, counted in a unit test, and one wait less for the viewer. The skipped read was 50 rows and 2,710 bytes on a test channel with 24 own characters. A channel's own characters and viewer sprites are checked as before. Risk: low.

- `server/worker.ts`: `profile()` looks in the built-in list first and asks the room only for other ids.
- `tests/fewer-trips.test.ts`: counts the room requests, and covers own, foreign and unknown characters.
