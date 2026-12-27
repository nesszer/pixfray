---
bump: patch
---
Test helpers: one shared copy of the fake edge cache (tests/fake-edge-cache.ts) and of the room-read helpers (tests/channel-room.ts), one shared signed Eventsub request builder (tests/eventsub-request.ts) for the points and owner tests, one shared figure module (tests/rig-figure.ts) for the walk and rig tests, and one shared fake box helper (tests/fake-box.ts) for the ui-box-flow and shots-box tests. The worker test's dev request takes an explicit method. The rig's diffFraction is exported from src/rig.ts so the rig test checks the product function. Removes duplicate and dead test code; no test was deleted or weakened.
