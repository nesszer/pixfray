---
bump: minor
page: Drag into OBS
---
The Stream setup tab has a tile that streamers drag onto the OBS preview to add the overlay, so nobody types a size.

- `admin/index.html`, `src/setup.ts`, `src/obs-link.ts`: the tile is the overlay link plus OBS's `layer-name`, `layer-width` and
  `layer-height`; a click copies the link. The by-hand steps and the URL field fold under one line.
- `public/dashboard.css`: `.obs-tile`, hidden on touch screens.

<!-- page -->
- New: drag the PixFray overlay tile from Stream setup straight into OBS. The name and size fill in by themselves.
