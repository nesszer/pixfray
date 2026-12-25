---
bump: patch
---
The fighter page no longer downloads all 194 character sheets (about 19 MB) on open: a collapsed picker loads the 12 or 13 it shows. "Show all" still loads the rest, for the 3D thumbnails.

- `src/ui.ts`: `addSprite` takes `lazy`; a lazy sprite waits on one shared IntersectionObserver (200px margin) before it requests its picture, and `destroy()` stops watching it.
- `src/dashboard/state.ts`: `thumb()` passes `lazy: true` for the character picker (after its first 12 tiles) and Ranks; the `/play/` channel rows pass `lazy: false`.
- `tests/lazy-sprites.test.ts`: lazy sprites request nothing until they intersect, then load their current picture.
- `tests/ui.ts`: the collapsed picker fetches fewer than 40 character sheets.
