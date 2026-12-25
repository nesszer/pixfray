---
bump: patch
---
The 39 Sengoku and Xianxia fighters in the character build are now one line each. The expanded list of 179 fighters is identical entry by entry, in the same order, to the hand-typed version.

- `scripts/build-characters.ts`: `wyHero`, `wyMob` and `wyBoss` build the frame paths.
- Lines: 1009 removed, 74 added (`git diff --stat` for the script).
- Risk: low. This is an offline script, and no shipped picture or JSON changes.
