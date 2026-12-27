---
bump: patch
---
The browser tests run faster and no longer fail at random, and 77 repeated tests are gone.

- 77 tests are deleted because other tests do their job. For each, at least one break in the code it was for was tried,
  and a test that stays noticed it. A reviewer then read all 77 and found nothing that only they guarded.
- Trims in the tests that stay: asserts that only checked the test's own stub or repeated another assert, screenshots
  nobody compared, fixed sleeps, and loops that ran the same case many times.
- `tests/seed-local.ts` puts the test logins in the right local database. Box runs failed once the one a box kept was over
  6 hours old.
- Four tests that failed at random are fixed. Blood Browser can report an iframe's load as the page's own, and
  Playwright then waited 30 s for a page load that never came (`scripts/lib/box-browser.ts`). The click on the home
  page's Rules link now waits until the link stops moving (`tests/ui.ts`). `tests/faster-box.test.ts` tries again when
  it can't delete its temp folder yet.
- `src/intro/chat.ts`: the fourth was a real bug. With reduced motion, a rounding error could show the home page's duel
  just before its end; it now always shows the finished duel.
- `scripts/lib/ui-box.ts`: each box of `bun run test:ui:box` runs four tests at a time, not two. The run takes about
  55 s.
