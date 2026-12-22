---
bump: patch
---
Browser tests no longer leave Chrome or its profile folders behind, and run hidden by default.

- `tests/chrome.ts`: a small watcher process ends Chrome when the test process ends, even when it is killed.
- `tests/chrome.ts`: headless unless `HEADLESS=0`.
- `tests/chrome.ts`: `close()` removes its profile folder; each launch removes leftover ones older than a day.
