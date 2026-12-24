---
bump: minor
page: Room to roam
---
Fighters on the overlay go their own way instead of bunching up, and the overlay loads far less.

- `src/served/crowd.ts`: `walkStep` strolls each fighter to a spot of its own between its neighbours, then rests.
  Before, a walker followed a neighbour going its way and turned only when met head-on, so within minutes the stage
  marched one way in a clump. The gap to keep grows as the stage empties (`roomGap`, `floorGap`), and a stage holds width / (1.1 × size) fighters (29 at 1920 px, was 42).
- `src/served/overlay-sprites.ts`: a character's pictures load when it first comes on stage, not all 194 (18 MB) at
  every start. A failed load is retried after 30 s, and one that takes over a
  second shows the plain figure meanwhile.
- `src/served/overlay-draw.ts`: everyone stands on one floor line (each had a random height of 0 to 28 px), and a
  nameplate that would cover another moves a row lower. Names draw at 16 px (was 20) and titles at 13 px (was 14), in Tahoma, a lighter shade of the
  chat color and a solid black outline, so they stay readable on a phone and on a PC with chat open. Fighters and nameplates draw on whole pixels, so slow walks
  don't shimmer.
- `tests/overlay-bench.ts`: what the overlay costs a streamer, per frame and at start.

<!-- page -->
- Changed: Fighters spread out, each going its own way, instead of bunching up and marching together.
- Changed: Fighters all stand on the same floor line, with smaller, brighter names that overlap less.
- Changed: The overlay holds 29 fighters at the default size (was 42), so each has room to walk.
- Fixed: The overlay loads only the characters on stage, and slow walks no longer shimmer.
