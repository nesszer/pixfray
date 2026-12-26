---
bump: patch
---

Makes the browser tests faster on a box by running independent parts side by side and waiting for the real condition instead of a fixed time.

- `tests/chrome.ts`: closing Chrome no longer waits for an answer a finished Chrome never sent (it ends when Chrome exits).
- `tests/smoke.ts`: 33.1 s before, 8.6 s median after on a box (5 runs, all exit 0); the home page, demo, chat and live parts run side by side in two Chromes.
- `tests/dev-ui.ts`: 14.0 s before, 5.96 s median after on a box (5 runs, all exit 0); the signed-out, not-configured, sign-up and configured pages run side by side in three Chromes.
- `tests/shaders.ts`: 11.6 s before, 5.02 s median after on a box (5 runs, all exit 0); four Chromes start while the page builds, and the 11 checks run on those pages at once.
- `tests/twitch-loop.ts`: 9.1 s before, 5.58 s median after on a box (5 runs, all exit 0). This is 1.6x, so it did not reach 2x. The fake clock moves the admin page's 3-second re-read, and sign-in waits for the refused redirect instead of a page load.
- `tests/overlay-gpu-restart.ts`: 2.9 s before, 2.06 s median after on a box (5 runs, all exit 0). This is 1.4x, so it did not reach 2x. The wait for the redraw is now the real condition (five pictures drawn again) instead of a fixed 1.5 s.
