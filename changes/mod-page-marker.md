---
bump: patch
---
The mod page's refresh no longer reads the "mod access was connected once" marker from AuthStore every time. With a connected channel, 100 refreshes (5 minutes at one every 3 s) made 400 Durable Object requests and now make 301, counted in a unit test; at 1,200 refreshes an hour that is about 4,800 before and 3,612 after on one isolate. The marker is never deleted and only its existence is used; the token is still read on every refresh. Risk: low.

- `server/auth.ts`: `modsconnected:<login>` joins the records kept 5 minutes per isolate.
- `docs/CONTRACTS.md`: the marker and the per-isolate copies.
- `tests/fewer-trips.test.ts`: counts the reads of 20 refreshes.
