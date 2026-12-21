---
bump: patch
---
A scored picture set for the automatic sprite cutout, so a change to it can't make cutouts worse unnoticed.

- `tests/fixtures/cutout/`: 26 public-domain and CC0 pictures (busts, full-body people, animals, drawings,
  landscapes, flat backgrounds) with truth masks from alpha cutouts, built by `scripts/cutout-set.ts`.
- `scripts/sprite-score.ts` (`bun run score:cutout`): per-picture IoU and keep-whole decisions, the means,
  `--sheet` contact sheet, `--write-baseline`.
- `tests/cutout-score.test.ts`: pins the baseline (mean IoU 0.453, subject pictures 0.452, 16/26 keep-whole
  decisions right).
- `scripts/lib/png-io.ts`: decodes 8-bit grey and grey+alpha PNGs; `encodePngRgb` writes filtered RGB PNGs.
