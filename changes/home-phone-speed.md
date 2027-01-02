---
bump: patch
---
The home page starts its scenes sooner on a slow phone and no longer freezes while the arena is set up.

- `src/start-cast-loader.ts`: `prefetch()` requests the rest of the cast's pictures during the world build; the pump builds ready units in 24 ms slices instead of one unit per 50 ms timer.
- `src/start-scene.ts`: starts picture loading after the cast is planned and yields to the page between the arena's setup steps and before shader compilation.
