---
bump: patch
---
The fighter page character picker loads each character sheet only when its tile nears the screen, so a collapsed picker no longer downloads all 194 sheets (about 19 MB) on open.

- `src/ui.ts`: `addSprite` takes `lazy`; a lazy sprite waits on one shared IntersectionObserver (200px margin) before it requests its picture, and `destroy()` stops watching it.
- `src/dashboard/state.ts`: `thumb()` passes `lazy: true` for the character picker (except its first 12 tiles and the picked one) and Ranks; the `/play/` channel rows pass `lazy: false`.
- `tests/lazy-sprites.test.ts`: lazy sprites request nothing until they intersect, then load their current picture.
- `tests/ui.ts`: the collapsed picker fetches fewer than 40 character sheets.
