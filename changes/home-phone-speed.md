---
bump: patch
---
The home page readies the rest of the cast and its later scenes sooner on a slow phone and no longer freezes while the arena is set up. The first 3D frame stays about the same (within about 0.1 s on a slow phone).

- `src/start-cast-loader.ts`: `prefetch()` requests the rest of the cast's pictures during the world build; the pump builds ready units in 24 ms slices instead of one unit per 50 ms timer.
- `src/start-scene.ts`: starts picture loading after the cast is planned and yields to the page between the arena's setup steps and before shader compilation.
