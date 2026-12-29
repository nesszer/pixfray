---
bump: minor
page: Stream Avatars comparison
---
A static comparison page for streamers who look for a Stream Avatars alternative, with a dated, sourced table that says where Stream Avatars is better. The page has a pixel-gradient seam and a 17-second duel clip that loads only on press. The start page links to it from its setup section.

- `stream-avatars-alternative/index.html`: the page and its head tags.
- `src/alternative.css`: the page styles and the pixel-gradient bands.
- `public/assets/clips/`: the duel clip and its poster.
- `start/index.html`: one quiet link in the setup section.
- `server/hosts.ts`: the page is a public page.
- `server/worker.ts`: the trailing-slash redirect.
- `server/clips.ts`: byte ranges for the clip, which iPhone Safari needs to play it.
- `cloudflare.config.ts`: the page routes.
- `public/_headers`: the page security headers.
- `DESIGN.md`: the pixel-gradient rule.

<!-- page -->
- New: a comparison page with Stream Avatars at /stream-avatars-alternative/, including a 17-second duel clip.
