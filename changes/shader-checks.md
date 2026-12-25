---
bump: patch
---
The home page's film and bevel shaders are checked by what they draw, not only that they load.

- `tests/shaders.ts`, `tests/shaders-page.ts`: render each shader alone at a fixed time on a known picture and check
  the pixels (`bun run test:shaders`; also part of `bun run test:all`).
