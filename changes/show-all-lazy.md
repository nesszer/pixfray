---
bump: patch
---
After "Show all" on the fighter page, the remaining character sheets load as they scroll near the screen. Before, a slow device, or a switch to another tab and back, downloaded all of them at once.

- `src/voxthumb.ts`: 3D thumbnails draw only when their tile nears the screen; the idle pass over every shown tile (`voxAll`) is gone. Tiles scrolled past before their turn no longer hold up the ones on screen. A sheet that takes over 10 s to arrive still gets its thumbnail.
- `tests/ui.ts`: after "Show all" and a tab switch the page fetches only nearby sheets, and the last tile gets its thumbnail once scrolled to.
