---
bump: minor
page: Room to roam
---
Fighters on the overlay go their own way instead of bunching up, and the overlay loads far less.

- `src/served/crowd.ts`: `walkStep` strolls each fighter to a spot of its own between its neighbours, then rests.
  Before, a walker followed a neighbour going its way and turned only when met head-on, so within minutes the stage
  marched one way in a clump. The gap to keep grows as the stage empties (`roomGap`, `floorGap`), lanes no longer let
  two fighters stand inside each other, and a stage holds width / (1.1 × size) fighters (29 at 1920 px, was 42).
- `src/served/overlay-sprites.ts`: a character's pictures load when it first comes on stage, not all 194 (18 MB) at
  every start. A failed load is retried after 30 s.
- `src/served/overlay-draw.ts`: every fighter and nameplate draws on whole pixels, so slow walks don't shimmer.
- `tests/overlay-bench.ts`: what the overlay costs a streamer, per frame and at start.

<!-- page -->
- Changed: Fighters spread out, each going its own way, instead of bunching up and marching together.
- Changed: The overlay holds 29 fighters at the default size (was 42), so each has room to walk.
- Fixed: The overlay loads only the characters on stage, and slow walks no longer shimmer.
