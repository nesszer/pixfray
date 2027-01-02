---
bump: patch
---
Boss overlays draw from a small idle-only sheet first and prefetch the rest sheet during the entrance, so the first draw is 2.9x faster and the idle sheet is 3.6x smaller, at the cost of one extra request for the rest sheet.

- `scripts/build-characters.ts`: split the 18 chat boss atlases into `<id>-idle.png` (idle frames) and `<id>-rest.png` (walk, jump, attack, ko, cheer); catalog entries keep the idle frames in `url` and add `restUrl`.
- `src/served/overlay-sprites.ts`, `overlay-draw.ts`, `overlay-boss-paint.ts`, `overlay-boss-props.ts`, `src/ui.ts`, `src/start-duel.ts`: draw bosses from the idle sheet first, prefetch the rest sheet and fall back to idle when rest frames are missing or fail.
- `public/assets/<id>.png`: the old full sheets remain as cache-compatibility aliases for clients holding a cached `characters.json` or an open page; they add ~5.3 MiB (5,545,307 B) of source asset weight.
- `docs/ASSET_LICENSES.md`, `docs/CONTRACTS.md`: list both old and new files and the split catalog fields.
