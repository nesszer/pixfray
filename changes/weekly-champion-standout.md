---
bump: patch
page: Clearer weekly champion
---
The weekly crown race winner now stands out from the shop Crown hat and the buyable Champion title: a longer
tag, a dark-outlined crown and a stronger crisp pixel glow behind the fighter.

- `src/served/crown.ts`: 15x8 outlined crown sprite, cached pixel-band glow sprite with pixelated blitting, `CHAMPION_TITLE` and `clampLabelX`.
- `src/served/overlay-draw.ts`: draws the glow behind the fighter, uses the `WEEKLY CHAMPION` tag in champion gold and clamps the wider title inside the screen edges.
- `docs/DUELS.md`: names the `WEEKLY CHAMPION` tag.

<!-- page -->
- Changed: Last week's crown race winner now shows a WEEKLY CHAMPION tag, a dark-outlined crown and a stronger pixel glow on stream so they stand out from the shop crown and title.
