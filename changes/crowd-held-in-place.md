---
bump: patch
page: Crowded stage
---
Overlay: on a stage full at its cap, a walker no longer stands stuck for seconds between two neighbours. A walker
turned for any same-band neighbour ahead within nameplate reach, even one walking away the same way; at the cap
everyone is in reach both ways, so neighbours flipped in step and a walker between two head-on ones stood up to 6.1 s
(23 s on one of 100 seeds). Now it follows a neighbour walking away and turns only for one coming its way or standing
(knocked out, held, duelling). Longest hold on the full-stage test: 0.6 s (100 seeds: 1.2 s, none over 2 s).

- `src/served/crowd.ts`: `blocked()` takes a `walks` predicate and skips a neighbour walking away; `walkStep()`
  (turn at most every `TURN_EVERY` = 1.5 s, then walk) and `keepOnStage()` are the free walker's frame step, shared
  by `moveFighter` and the tests.
- `src/served/overlay-move.ts`: `moveFighter` calls `walkStep` and `keepOnStage`.
- `tests/crowd.test.ts`: the full-stage todo is a real test; new tests for duels on a full stage, fighters joining
  and leaving at the cap, small stages at their caps and a four-walker case, all driving `walkStep`.

<!-- page -->
- Fixed: fighters on a full stage keep walking instead of standing stuck between neighbours.
