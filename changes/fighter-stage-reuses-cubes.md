---
bump: patch
---
The 3D fighter stage keeps built cube bodies and pets when only another part of the look changes, and keeps up to four retired parts to bring back, cutting hover and look-switch work.

- `src/ui.ts`, `src/look-key.ts`: name the body and each pet slot separately, including uploaded picture URLs and readiness.
- `src/fighter3d.ts`, `src/part-cache.ts`: reuse unchanged parts, revive retired ones during or after their leave animation, restart the gather-in, cap retired parts at four, and free every buffer on `dispose()`.
- `src/intro/world.ts`: free the temporary environment-bake scene and return its target so the stage can dispose it.
