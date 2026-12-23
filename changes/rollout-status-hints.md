---
bump: patch
---
Two output fixes in the local rollout tooling, found on the first production release with it (0.18.15).

- `rollout status`, `check` and `rollback` showed a version deployed before the `BUILD_COMMIT` binding as "unknown
  commit". They now name the commit from its `main-<sha7>` tag, marked `(from tag)`, through the same lookup the
  deploy guard uses (`commitFromTag` in `scripts/lib/deploy.ts`, shared by `liveCommit` and `versionLine`).
- `rollout status` on a version that a full deploy put at 100% suggested a bare `rollout rollback`, which refuses
  there. Its undo line now comes from `rollbackCommand` (also used by `rollout check`'s failure hint): bare during a
  split or right after a promote, else `--version <uuid>` with the version a bare rollback would pick. When
  the deployments list names no earlier version, it prints a literal `<uuid>` to fill in.
