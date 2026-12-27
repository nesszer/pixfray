---
bump: patch
---
The tap and pose workers load their MediaPipe model through one shared module, `src/worker-model.ts`. The fetch with its size and SHA-256 check, the blob URL open, and the GPU-then-CPU start are the same code in both; each worker keeps its own model address, size, hash and class.

- `src/worker-model.ts`: `checkedModel` and `openTask`, moved out of `src/tap-worker.ts` and `src/pose-worker.ts`.
