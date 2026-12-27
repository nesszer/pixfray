---
bump: minor
page: Try it with your name
---
The sign-up page is a scroll through five scenes of a live 3D arena: a duel under the name someone types, two chatters
fighting, a loot drop, a raid, and the sign-in again.

- `src/start-scene.ts` draws the arena with the home page's world and voxel fighters; `src/start-props.ts` holds its
  chest, cubes and effects. It draws only while on screen.
- `src/start-pace.ts`: a slow machine gets a smaller picture first, then stills. No WebGL, a lost graphics context, art
  that can't load or a short window gets the same stills (`public/assets/scene/start-*.webp`). Reduced motion gets one
  still per scene.
- `src/start-duel.ts`: reads the channel name (a name, @name or twitch.tv link) and plans a duel in the game's ranges.
- `src/start.ts`: the channel question and sign-in problems take the first scene. Sign-in, confirm, switch account and
  the Turnstile check work as before.
- `start/index.html`: a link preview with its own picture, `og-start.png` (`scripts/og-image.ts`). The page has no
  **Pick your fighter** button.

<!-- page -->
- New: The sign-up page opens on a 3D arena. Type your channel to see your name in a fight, then scroll through a duel, a loot drop and a raid.
