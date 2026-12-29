---
bump: minor
page: Watch PixFray in one minute
---
A one-minute PixFray video on the home page, between the arena and the setup steps. It loads only on press.

- `start/index.html`, `src/start.css`: the video section and a link to the full-quality file.
- `site.config.js` `media`: the public R2 bucket the video plays from; it is too big for the site's own files.
- `server/security.ts`, `public/_headers`: `/` and `/start/` alone may play media from that origin.
- `public/assets/clips/one-pixel.jpg`: the poster.

<!-- page -->
- New: a one-minute PixFray video on the home page.
