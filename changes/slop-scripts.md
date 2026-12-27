---
bump: patch
---
Behind-the-scenes cleanup of the scripts and their libraries, with no change to what the scripts do:

- Removes unused exports, duplicate helpers and stale comments.
- Deploy reads the health check through one helper (`healthRead`), and the rollback commands share one text (`rollbackBase`).
- The tap model and the pose model share one download, size and SHA-256 check, cache and error path (`cachedModel` in `scripts/lib/model-file.ts`), with a fake-fetch test in `tests/cached-model.test.ts`.
