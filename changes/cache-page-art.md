---
bump: patch
---
Repeat visits reuse the page font, home stills and scene pictures for a day instead of asking about each one again.
The files keep their names, so tests/cache-fixed-names.test.ts pins their bytes.

- `public/_headers`: a day plus a week of `stale-while-revalidate` for `/assets/fonts/*`, `/assets/home/*` and `/assets/scene/*`.
