---
bump: patch
page: Faster sprites
---
Making a sprite from a picture is about twice as fast the first time and three times as fast after that, with the same result to the pixel.

- `src/gridcut.ts`: a max flow on the pixel grid that keeps its search trees between pushes and its flow between rounds, in place of an edge list built anew each round. In Node the graph cut takes 12 ms on average, 87 ms before (first call: 24 ms, 99 ms before).
- `src/autosprite.ts`: a heap that moves each entry once instead of swapping for the distance from the border, tables for the color math, and pictures with no clear subject skip the cut. Whole sprite, first picture: median 106 ms, 219 ms before (slowest 127 ms, 346 ms before). Later pictures: median 56 ms, 170 ms before.
- `src/walk.ts`, `src/sprite-worker.ts`: the walk uses the art its sprite just made. Median 33 ms, 97 ms before.
- `tests/cutout-exact.test.ts`: stored results of the old version on the 26 pictures, with a tap, with the background kept, on parts of two pictures, and through the worker.

<!-- page -->

- Changed: Turning your picture into a sprite is about twice as fast.
