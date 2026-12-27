---
bump: patch
page: Sign-up on slow computers
---
The 3D sign-up page runs smoother on slow computers. Simulated on one Mac, not on real slow machines.

- `src/intro/voxels.ts`: cubes at rest are no longer placed again on every frame, and a fighter builds without a list
  per pixel. The home page and the fighter page share it.
- `src/start-pace.ts`: a weak graphics card loses smooth edges first, then resolution. A slow processor keeps the sharp
  picture, since a smaller one doesn't help it. A picture made smaller by a busy moment can grow back once.
- `src/start.ts`: a browser that draws without a graphics card gets the pictures at once and downloads no 3D code.
- `src/start-scene.ts`: the graphics programs are built before the first drawing, while the page still answers.

<!-- page -->
- Fixed: the sign-up page runs smoother on slow computers, and shows pictures right away where there is no graphics card.
