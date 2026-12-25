---
bump: patch
---
The picture tools use far less CPU, with byte-identical results. Building the idle pictures takes 0.6 CPU seconds instead of 2.5, the two tests that decode every sprite sheet take 0.7 instead of 4.1 together, and the cutout contact sheet no longer cuts each picture twice (4.6 CPU seconds instead of 8.3). `bun run build` peaks at about 490 MB instead of 850 and takes 1.8 CPU seconds instead of 2.2, with the same output.

- `scripts/lib/png-io.ts`: one unfilter loop per PNG filter, a `decodeCrop(buf, rect)` that equals `crop(decodePng(buf), rect)`, `zlib.crc32` for chunk checksums, a sized inflate buffer, and typed-array resize weights.
- `scripts/build-idle.ts`: the idle picture decodes only its frame with `png.decodeCrop`.
- `scripts/lib/thumb-hash.ts`: `idleHash` decodes only its frame with `decodeCrop`.
- `scripts/lib/cutout-score.ts`: `loadSet` takes a `keep(index)` filter, so a thread decodes only the pictures it scores.
- `scripts/lib/cutout-threads.ts`: each thread loads its own share with `loadSet(undefined, (i) => i % THREADS === share)`.
- `scripts/sprite-score.ts`: the masks are kept while scoring, and the contact sheet draws `masks[i]` instead of cutting each picture again.
- `package.json`: `build` limits the bundler's threads and reuses Node's compile cache; `test:twitch-loop` builds through it.

A palette picture with a broken index outside the cropped frame no longer stops the crop; `tests/idle-pictures.test.ts` still decodes every sheet in full.
