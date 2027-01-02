---
bump: patch
---
Rooms skip the schema DDL on a warm wake when `schema_version` is current.

- `server/channel.ts`, `server/schema-version.ts`: checks one `schema_version` row first and skips the ~100 DDL statements when it matches `SCHEMA_VERSION`; the version is written after a full schema run and bumped with schema changes.
- `server/ranklog.ts`, `server/pets.ts`: rank_log pruning and unrolled legendary pet rolls still run on the fast path; a refused best-effort index build leaves the version unset so the next wake retries.
- `tests/schema-version.test.ts`: fast path, legacy migration, version bump rerun, prune and pet roll coverage; older-room tests clear `schema_version`.
