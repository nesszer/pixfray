---
bump: minor
page: Try it with your name
---
The sign-up page opens with a playable example fight for the channel name someone types, instead of the overlay demo.

- `src/start-arena.ts`: the 2D scene, its example chat, and the Duel, Loot drop, Raid and Pause buttons. One clock drives
  the story and the drawing, so it stops off screen, in a hidden tab and on Pause. Reduced motion fights only when asked.
- `src/start-duel.ts`: reads the channel name (a name, @name or twitch.tv link) and plans a duel in the game's ranges.
- `src/start.ts`: the channel question and sign-in problems move above the scene. Sign-in, confirm, switch account and the
  Turnstile check work as before.
- `start/index.html`: a link preview with its own picture, `og-start.png` (`scripts/og-image.ts`).

<!-- page -->
- New: The sign-up page shows a fight with your own channel name before you sign in. Type it, then try a duel, a loot drop or a raid.
