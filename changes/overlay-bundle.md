---
bump: patch
---
The OBS overlay loads as one bundled script instead of 51 separate modules, so it starts sooner on slow links.

- `vite.config.ts`, `scripts/lib/served.ts`: the build bundles the `overlay.ts` graph into `/overlay.js` with rolldown, minified; the other served modules stay one file each.
- `public/_headers`: `no-transform` is on the overlay page only, so Cloudflare compresses the script.
