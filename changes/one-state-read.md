---
bump: patch
---
The overlay reads `GET /api/state/:channel` once per fresh page load instead of three times. The channel-off check's answer is the arena's first snapshot, so the client no longer fetches it again when the socket opens. A socket that opens still gets its snapshot at once, and the client reads again after a reconnect or when the first read failed.

- `src/served/arena-client.ts`: takes the page's first read and reads again only after a reconnect or a failed first read.
- `src/served/overlay-sync.ts`: passes the first read to the arena client.
- `src/served/overlay.ts`: the channel-off check keeps its answer as the first read.
- `tests/arena-browser.ts`: asserts one state read on a fresh load.
- `docs/CONTRACTS.md`: section 3 on the state reads.
