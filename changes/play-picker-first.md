---
bump: patch
---
The `/play/` channel picker loads before the 3D duel bundle, so choosing a stream no longer waits on three/voxels.

- `src/intro/pick.ts`: load `main.ts` in `finally` after `pickChannel()` settles or after a 1.5 s timeout, catching picker errors so the example duel still starts; the picker keeps running so its rows and search appear when the request later resolves. Tradeoff measured on 6x CPU slow 4G phone: first 3D frame +93 ms (+2.5%) because 3D now starts after the picker renders; desktop picker 2.20x faster (2309 -> 1048 ms).
- `src/dashboard/thumb.ts`: import `voxthumb.ts` from `loadVoxThumb()` on the first live tile draw, not on picker load.
- `src/ui.ts`: load hats, pets and cosmetics from `loadLooks()` when a sprite, pet, look or stage first needs them.
- `intro/index.html`: drop the static `main.ts` script and mark the font preload `fetchpriority="low"`.
