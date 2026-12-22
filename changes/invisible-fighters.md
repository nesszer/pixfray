---
bump: patch
page: No more invisible fighters
---
Recolored fighters no longer turn invisible on stream after the browser's graphics process restarts.

- `src/served/pixels.ts`, `src/served/pets.ts`: the cached copies of recolored fighters and of pets stay in main memory. On the graphics card they went blank with a restart and the overlay kept drawing the blank copy until it was reloaded.
- `tests/overlay-gpu-restart.ts`: crashes the graphics process of a test Chrome and checks every cached copy still has pixels.

<!-- page -->
- Fixed: fighters with a recolor, and pets, could turn invisible on stream until the overlay was refreshed.
