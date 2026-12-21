---
bump: patch
---
Groundwork for tap-to-select on "Your own sprite": a measured tap hint for the automatic cutout.

- `subjectMask(img, hint?)` in `src/autosprite.ts` takes a segmentation model's confidence as hard seeds and prior
  for the graph cut and never keeps the picture whole; without a hint the cut is unchanged. `spritify`,
  `removeBackground` and the sprite worker pass the hint on. The fighter page doesn't use it yet.
- `scripts/sprite-score-tap.ts` (`bun run score:cutout:tap`): MediaPipe Interactive Segmenter (MagicTouch) in
  headed Chrome on the cutout score set with simulated taps; results in `tests/fixtures/cutout/tap-scores.json`
  (subject pictures: baseline 0.452, raw model 0.934, fused 0.922).
- New dependency `@mediapipe/tasks-vision` 0.10.35 (Apache-2.0), pinned exactly.
