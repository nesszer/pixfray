---
bump: patch
---
The overlay's browser test catches six faults it used to miss, and finishes in about 24 seconds instead of 39. Checks that could never fail or only repeated another test are gone.

- `tests/arena-browser.ts`: now fails when chat replaces a ranked player's name or color, when a ranked player's chat look is saved in the browser, when the channel's fighter limit is ignored, and when `fx=off` still draws sparks, glows or the knockout push-in. The two demo pages and the looks page run beside the others, and one page checks a good, a missing and a wrong-size walk sheet, in a duel and strolling, instead of four.
- `tests/arena-browser.ts`: no longer repeats the older-snapshot check (`tests/arena-state-once.test.ts` has it), the winner-banner check on the demo page, a fighter-limit number that the narrow-stage check covers, or a stale-build flag that can't turn on in this test.
- `tests/rollout.test.ts`: one helper for the second-read cases, without the repeats. The check that `scripts/release.ts` passes the shared planners on is left to `tests/dev-release.test.ts`.
- `tests/staging-overlay.ts`: Twitch sockets are recorded once, by the route that blocks them.
