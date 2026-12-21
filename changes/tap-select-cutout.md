---
bump: minor
page: Tap-to-select
---
Viewers can tap the subject of their picture to cut out their fighter sprite on the fighter page.

- `src/sprite-maker.ts`, `src/tap-worker.ts`: the source picture is shown on a canvas once loaded; a tap (or
  **Pick the subject** for the picture's center) marks the point and a module Web Worker runs MediaPipe's Interactive
  Segmenter (MagicTouch) on the GPU when available, else the CPU, returning a per-pixel confidence mask. A second tap
  replaces the first; **Clear tap**, a new file, unticking **Remove the background**, or an AI redraw goes back to
  the automatic cutout. A failed load shows "The tap tool could not load. Your picture uses the automatic cutout."
  and keeps the automatic cutout.
- `src/spritify.ts`, `src/sprite-worker.ts`: `removeBackground(img, tap?)` / `spritify({tap})` cut with the raw
  model mask (`TAP_CUT` 0.5), the variant that scored higher (subject mean IoU 0.934 against 0.922 fused); the fused
  hint path in `src/autosprite.ts` is removed as dead code.
- `src/tap-files.ts`, `vite.config.ts`: `@mediapipe/tasks-vision` 0.10.35 is pinned; the tap worker is its own
  chunk and the wasm files are copied from node_modules into `/assets/build/mediapipe-0.10.35/` at build time (not
  checked in). Nothing is requested until the first tap; the 6.2 MB model comes from storage.googleapis.com and is
  checked by size and SHA-256.
- `server/security.ts`, `public/_headers`: `WORKER_CSP` on `/assets/build/*` allows `'wasm-unsafe-eval'` and
  `https://storage.googleapis.com` for the tap worker; pages keep `PAGE_CSP` without either.
- `scripts/sprite-score-tap.ts`, `tests/fixtures/cutout/tap-scores.json`: scores only the raw mask that ships, and
  records `ships: {mask:"raw", cut:0.5}`.
- `tests/spritify.test.ts`, `tests/security.test.ts`, `tests/cutout-score.test.ts`, `tests/ui.ts`,
  `tests/csp-helper.ts`: unit and browser coverage (no tap-tool request before the first tap, tap changes the sprite
  and loads wasm, clear returns to automatic, failed model falls back with the message, long tasks <= 200 ms).
- Docs: `docs/STREAMER_SETUP.md`, `docs/PAGES.md`, `docs/CONTRACTS.md`, `docs/ASSET_LICENSES.md`,
  `docs/DEVELOPMENT.md`.

<!-- page -->
- New: tap your subject on the fighter page to cut out your sprite; the first tap downloads about 9 MB and clearing
  the tap returns to the automatic cutout.
