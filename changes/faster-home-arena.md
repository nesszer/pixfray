---
bump: patch
---
The home page arena draws its six fighters from their ready idle pictures (`public/assets/idle/<id>.png`, about 30 KB for all six) instead of six full sprite sheets (628 KB) and `characters.json`. On slow 4G the first 3D frame comes about twice as soon. The scene, the controls and the sound are the same. If `characters.json` fails to load, the arena still has its fighters.

- `src/intro/main.ts`: the fighters come from the idle pictures, which are asked for before the scene is built.
- `tests/intro-bench.ts` (new): the repeatable measurement of the intro, with four speed cases and a blocked-picture case.
- `tests/intro-load.ts` (new): checks what loads before the first 3D frame, and that the arena uploads the same geometry and makes the same draw calls.

Medians of 5 runs each with `node tests/intro-bench.ts`, both versions in turns on one box, before (commit f9d97fc) to after. Draw calls are counted, not drawn, because a box has no graphics card.

- slow 4G, 1440 px, 1x CPU: first 3D frame 6026 to 2931 ms, longest freeze 142 to 370 ms
- slow 4G, 390 px phone, 6x slower CPU: first 3D frame 6782 to 3413 ms, longest freeze 589 to 594 ms
- no network limit, 1440 px, 1x CPU: first 3D frame 1075 to 1057 ms, longest freeze 544 to 528 ms
- no network limit, 1440 px, 6x slower CPU: first 3D frame 1533 to 1526 ms, longest freeze 671 to 667 ms
- loaded before the first 3D frame at 1440 px: 1000 to 380 KB

One number gets worse: the longest freeze on slow 4G at 1x CPU, 142 to 370 ms. The suspected cause is the wait for shaders to compile, which the long download used to hide. It is shorter than the freeze on a fast network, and it happens behind the loader.

The home page no longer loads the sheets and `characters.json` ahead of the fighter page, so a visitor who goes on to that page downloads what it needs there.
