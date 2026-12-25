---
bump: minor
page: Try a duel on the home page
---
The home page opens on an example chat beside the ring instead of a scroll tour. A visitor sends `!fight @rin` and
watches the duel it starts. The tour's chapters (odds table, ladder, loot, stream) are gone from this page.

- `src/intro/chat.ts`: the example chat, HP plates and roll line. It runs without WebGL, over two stills in
  `public/assets/home/`.
- `src/intro/duel.ts`: the sample duel's timeline, with its numbers inside the real rules' ranges.
- `src/intro/main.ts`, `src/intro/world.ts`: the 3D ring follows that timeline; the tour's scenes are removed.

<!-- page -->
- New: Type `!fight @rin` in the example chat on the home page and watch the duel play.
- Changed: The home page is one short page now, with the links to pick a fighter or set up a channel at the top.
