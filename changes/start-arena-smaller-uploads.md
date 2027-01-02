---
bump: patch
---
The 3D arena on `/` sends less cube data to the graphics card each frame.

- `src/intro/voxels.ts`: a fighter uploads only the span of cubes whose matrices changed, and nothing when none did.
- `src/start-props.ts`: loose cubes upload only the span that moved, and nothing while none are in the air.
