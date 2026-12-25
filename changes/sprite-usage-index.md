---
bump: patch
---
A viewer's sprite status and an AI redraw read today's counts through an index, not the whole history (`server/sprites.ts`, `server/sprite-ai.ts`).
