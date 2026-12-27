---
bump: patch
---
The page tests on the boxes finish about 9 s sooner, and the check that compares Blood Browser with Chromium is back at full size.

- `scripts/lib/ui-box.ts`: a full run starts one dev server per box through `scripts/ui-ready.ts`, not two with a seeding step between them that `tests/ui.ts` never needed. It never uses a server from an earlier run.
- `tests/browser-match-page.ts`: 200 frames at 400 px again. Every graphics call is still made and compared, but only the frames around the 5 compared pictures are drawn, so it takes 21 s instead of 41 s.
