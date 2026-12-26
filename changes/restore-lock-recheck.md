---
bump: patch
---
A channel restore that stalls for over two minutes no longer replaces the undo point of a newer restore. It checks its
lock again before it writes the record, and tells the owner page when its own undo point wasn't saved.

- `server/developer-restore.ts`: `keepRestoreLock` runs just before the record write.
