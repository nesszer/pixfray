---
bump: patch
---
With reduced motion on, the start page's scene stays exactly where it is. Redrawing it at a new size, or with a new name on a label, used to move its clock on by a millisecond, which shifted a fighter by a tenth of a pixel.

- `src/start-scene.ts`: those redraws no longer advance the clock.
- `tests/ui.ts`: a resize and back must leave every label in place. This was also why "nothing moves by itself" failed now and then.
