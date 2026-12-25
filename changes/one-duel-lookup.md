---
bump: patch
---
The overlay looks up the running duels once per frame instead of once per fighter, so a crowded stage with many duels at once takes less script time and makes about half the garbage. The picture is unchanged.

- `src/served/overlay-draw.ts`: builds the open duels, the fighters by user id and the duel of each fighter once per frame, passes them to `moveFighter`, and reads the bar room once after the move loop; `drawHealthBar` takes the bar width.
- `src/served/overlay-move.ts`: `duelZones` and `moveFighter` take the frame's duels and fighters instead of searching the stage for each fighter; a duelist whose opponent is on stage skips the ground check.
- `src/served/overlay-duels.ts`: `barWidthOf` takes the room from a new `barRoom()`, which reads the meeting points once per frame.
