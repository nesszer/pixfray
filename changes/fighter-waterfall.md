---
bump: patch
---
The fighter page paints its grid, form and preview sooner: it draws once from the channel catalog and loads the 3D fighter and voxel thumbnails after first paint.

- `src/dashboard.ts`: removed the duplicate `/assets/characters.json` fetch and early render; `/api/catalog` is used once, with the static list as fallback when it fails or is empty.
- `src/dashboard/state.ts`, `src/dashboard/thumb.ts`: `startFighter3d()` and `startVoxThumb()` load `fighter3d.ts` and `voxthumb.ts` after the first `renderAll()`; the saveData and reduced-motion paths still skip them.
- `src/dashboard/load.ts`: `catalogOrStatic()` picks the channel catalog or the static fallback.
