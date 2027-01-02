---
bump: patch
---
The arena overlay starts its catalog fetch alongside the channel state read and skips the bundled characters file it
already contains.

- `src/served/overlay.ts`: the arena catalog read starts with `readChannel()`; off channels still show their off
  screen at once, and other link modes keep their old order.
- `src/served/overlay-sprites.ts`: `addCatalog` and `loadArenaCatalog` report whether entries arrived, so a failed or
  empty catalog falls back to `assets/characters.json`.
