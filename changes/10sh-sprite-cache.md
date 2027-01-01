---
bump: patch
---
Viewer sprite pictures and walk sheets are cached for 60 s in browsers and at the edge instead of a day with `immutable`, so a sprite a moderator removes stops showing within a minute. The contract also notes that the edge rate-limit rule covers `/assets/clips/` and `/stream-avatars-alternative`.

- `server/sprites.ts`: viewer sprite and walk responses use `Cache-Control: public, max-age=60`.
- `docs/CONTRACTS.md`: sprite cache note and edge rate-limit rule paths.
