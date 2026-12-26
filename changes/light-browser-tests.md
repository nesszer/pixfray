---
bump: patch
---
The page tests use about a third of the CPU on a cloud box. A box has no GPU, so Chrome drew every 3D frame on the CPU.

- `tests/light-chrome.ts`: `launchLight()` runs animation frames at 20 a second and draws a looping 3D picture once every
  5 seconds, plus the frame it stops on. Only where WebGL is drawn on the CPU; a Mac or Windows run is unchanged.
- `tests/light-chrome-last-frame.test.ts` checks that a stopped or cleared 3D picture is always drawn again.
- `tests/ui.ts`, `tests/arena-browser.ts` and `tests/dev-ui.ts` use it, with every assertion kept.
- `tests/arena-browser.ts` closes its two demo pages when their checks are done; they used to keep drawing.
- Measured on boxes. All 108 page tests over 7 boxes, 3 runs before and 3 after: from 158-161 s to 84-91 s, and from
  4525-4737 to 1580-1592 CPU seconds. `arena-browser`, 3 runs before and 6 after: from 163-166 to 60-68 Chrome CPU
  seconds, and from 1166-1196 to 806-1113 MB at peak. `dev-ui`, 3 runs before and 3 after: from 37-38 to about 29
  Chrome CPU seconds.
