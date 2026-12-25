---
bump: patch
---
Three browser-side encode paths now recover. An older character repack no longer overwrites a newer atlas, and a failed atlas encode shows "Could not pack the pictures. Try fewer or smaller frames." instead of leaving Save disabled with no message. In the sprite maker, a failed encode in Send or AI redraw resets its busy flag and shows an error, so the next click works. The success paths are unchanged.

- `src/served/upload.ts`: each repack gets a run number, and only the newest run applies its atlas or reports its encode failure.
- `src/sprite-maker.ts`: Send and AI redraw catch an encode or request failure, reset `sending` or `redrawing`, and show an error.
- `tests/encode-failures.ts`: headless Chrome cases for the overlapping repack, the null `toBlob`, and the failed encode in Send and AI redraw.
- `tsconfig.node.json`, `tsconfig.node-all.json`: type-check `tests/encode-failures.ts` with DOM and Workers types, since it imports the CSP helper.
- `scripts/test-all.ts`: runs `encode-failures` with the server.
- `scripts/lib/test-box.ts`: adds `encode-failures` to the shaders job.
- `tests/test-box.test.ts`: lists `encode-failures` as a passing job.
