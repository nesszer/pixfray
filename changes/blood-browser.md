---
bump: patch
---
The browser tests on cloud boxes run in Blood Browser instead of Chromium. A box that does not pass there runs again in
Chromium, and that result counts. `TEST_BROWSER=chromium` or `TEST_BROWSER=blood` runs only that browser.

- `scripts/box-browser.sh`, `scripts/box-chrome.sh`: set up and start the browser on a box, each download checked against a
  fixed sum. Both browsers draw 3D with Mesa's software driver, which is faster than SwiftShader.
- `tests/browser-match.ts`: plays one 3D scene in both browsers and compares every graphics call and the pictures.
- `tests/ui.ts`: each page that runs at the same time gets its own browser on a box, so two run at once there; the check-in
  test keeps its test mode across a refresh; the disposal test counts again when the bloom pass is dropped mid-count.
