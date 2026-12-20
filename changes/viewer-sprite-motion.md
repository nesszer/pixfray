---
bump: minor
page: Viewer sprites move
---
Single-frame sprites (every approved viewer sprite) now move on stream instead of standing still: a walk bob and
squash, an idle breath, a lean and white flash on a strike, a tilt back on a hit, and afterimages behind a heavy
strike when `fx` is on. The overlay computes each pose from its own clock; nothing new is stored, fetched or run on
the Worker.

- `src/served/overlay-motion.ts`: `singlePose`, a pure pose for single-frame sprites on whole pixels and whole
  degrees, and the fixed `FLASH_FILTER` set so the tinted-frame cache stays bounded.
- `src/served/overlay-draw.ts`: `drawFighter` draws single-frame sprites with the pose and the afterimages;
  multi-frame characters draw as before.

<!-- page -->
- New: Approved viewer sprites walk, breathe, lean into their strikes and rock back when hit on stream.
