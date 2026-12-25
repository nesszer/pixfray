---
bump: patch
---
"Show all" on the fighter page no longer downloads every character sheet at once: the rest load as they scroll near the screen.

- `src/voxthumb.ts`: 3D thumbnails draw only when their tile nears the screen; the idle pass over every shown tile (`voxAll`) is gone. A sheet that takes over 10 s to arrive still gets its thumbnail.
- `tests/ui.ts`: after "Show all" the page fetches only nearby sheets, and the last tile gets its thumbnail once scrolled to.
