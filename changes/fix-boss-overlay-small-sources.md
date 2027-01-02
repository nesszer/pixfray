---
bump: patch
---
Chat boss text on the overlay fits smaller OBS Browser Sources and keeps every line on screen.

- `src/served/overlay-boss-paint.ts`: the boss sign, damage numbers, off-stage hit rows and win or escape banners reflow on short or narrow stages, and the ending lines draw outside the knockout push-in zoom.
- `src/served/overlay-boss-name.ts`: the big entrance name shrinks to fit short stages.
- `src/served/overlay-fx.ts`: knock-out text stacks clear of the boss sign and fighter names; any that don't fit stay hidden.
