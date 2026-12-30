---
bump: patch
page: A new end card
---
The site and the home page video no longer call PixFray free, and the video's end card no longer names one platform.

- The video: the end card says "A game for livestream chat". Everything else is the same.
- `start/index.html`: plays `pixfray-one-pixel-3-web.mp4` and links `pixfray-one-pixel-3.mp4`. The earlier files stay in storage for a rollback. The lead line and both descriptions drop "free".
- `stream-avatars-alternative/index.html`: no "free" in the title, heading or text, and no price row or price source.
- `public/assets/clips/one-pixel.jpg`: the poster shows the new end card.
- `tests/public-pages.test.ts`: fails if a landing page or the README calls PixFray free.

<!-- page -->
- Changed: The home page video ends on a new card: a game for livestream chat.
