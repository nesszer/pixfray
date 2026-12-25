---
bump: patch
---
Unused code was removed from the developer API and the page helpers with no change in behaviour.

- `server/developer.ts`: unused request field, unused exports and optional parameters removed from the developer API.
- `src/ui.ts`: unused sprite handle methods, pet option and parameters removed from the page helpers.
- `src/dev.ts`: unused state fields removed from the developer page.
- `src/api.ts`: comments on the any-typed data field corrected.
- `src/parse.ts`: unused type exports removed.
- `tests/lazy-sprites.test.ts`: two cases for the removed sprite methods deleted.
