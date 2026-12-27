---
bump: patch
---
The built character sheets (`/assets/<name>.png`, 194 files) now ship as lossless WebP under the same URLs, so the
download drops from 18,975,002 to 13,440,242 bytes. The build encodes them in `scripts/lib/webp-sheets.ts` after the
client bundle is written, and checks each one decodes to the same pixels as its PNG. Encoded files are cached in
`node_modules/.cache/webp-sheets` by content hash. `public/_headers` sends `Content-Type: image/webp` for those paths;
the cache rule is unchanged.

- `vite.config.ts`: the `webpSheets` plugin runs on `closeBundle`.
- `public/_headers`: `Content-Type: image/webp` on `/assets/:name.png`.
- `package.json`, `bun.lock`: `sharp` 0.35.5 as a dev dependency, the version already in the lockfile.
