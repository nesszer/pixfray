---
bump: patch
---
Character tiles that stand still now load one small picture of the character instead of its whole animation sheet.
The sheet loads when a tile is hovered, focused or picked, and the picture stays on screen until it arrives.

- `scripts/build-idle.ts`: writes `public/assets/idle/<id>.png`, one frame of each built-in sheet, cropped losslessly.
- `scripts/build-characters.ts`: writes the idle picture for each new character.
- `src/ui.ts`: still tiles draw the idle picture; a character without one (uploads, custom) uses its sheet.
- `public/_headers`: `/assets/idle/:name.png` gets the same cache rule as the sheets.
