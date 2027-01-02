---
bump: patch
---
The `/play/` channel picker loads before the 3D duel bundle, so choosing a stream no longer waits on three/voxels.

- `src/intro/pick.ts`: load `main.ts` in `finally` after `pickChannel()` settles, catching picker errors so the example duel still starts.
- `src/dashboard/thumb.ts`: import `voxthumb.ts` from `loadVoxThumb()` on the first live tile draw, not on picker load.
- `src/ui.ts`: load hats, pets and cosmetics from `loadLooks()` when a sprite, pet, look or stage first needs them.
- `intro/index.html`: drop the static `main.ts` script and mark the font preload `fetchpriority="low"`.
