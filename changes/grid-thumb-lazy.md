---
bump: patch
---
Ready-picture character grid tiles only load once they are near the screen, so Show all no longer fetches the whole catalog at once.

- `src/dashboard/thumb.ts`: a shared `IntersectionObserver` (100px margin) sets each tile's `img.src` when it comes near the viewport; the first 12 grid tiles and the picker rows (`lazy: false`) still load eagerly; a failed load still falls back to the live canvases.
