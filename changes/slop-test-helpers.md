---
bump: patch
---
Test helpers: one shared copy of the fake edge cache (tests/fake-edge-cache.ts) and of the room-read helpers (tests/channel-room.ts), and the rig's diffFraction (exported from src/rig.ts so the rig test checks the product function). Removes duplicate and dead test code; no test was deleted or weakened.
