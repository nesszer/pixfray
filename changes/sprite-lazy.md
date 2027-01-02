---
bump: patch
---
The channel page loads the sprite maker only after sign-in and starts its worker only on the first picture, so signed-out visits download neither, and a signed-in viewer who never picks a picture doesn't download the worker.

- `src/dashboard.ts`: the sprite maker is a dynamic import inside the signed-in branch.
- `src/sprite-maker.ts`: the sprite worker is created lazily on first use.
