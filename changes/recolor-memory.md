---
bump: patch
---
The overlay no longer keeps a recolored copy of every chatter it has drawn since it loaded. A copy goes once its sprite
has not been drawn for 30 seconds, so memory follows who is on stage, not how long the stream has run.

- `src/served/recolor-cache.ts`: `recoloredFrame` (moved from `cosmetics.ts`) notes when each copy was last drawn, and
  `sweepRecolored` drops the idle ones, at most every 5 s.
- `src/served/overlay-draw.ts`: the draw loop sweeps after drawing, and its idle check sweeps an empty stage.
