---
bump: patch
---
Browser tests take turns on a machine. Several checkouts testing at once shared one graphics card with the screen and
made the owner's Mac lag.

- `tests/chrome.ts`: `launchChrome()` waits until no other browser test on the machine has Chrome open.
- `tests/ui.ts`: opens 2 pages at once instead of 4; `UI_JOBS` still changes it.
