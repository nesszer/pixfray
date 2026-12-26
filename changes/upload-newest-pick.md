---
bump: patch
page: Newest picture wins
---
On the character upload page, an earlier picture that finishes loading late no longer replaces the one picked last.

- `src/served/upload.ts`: each file input counts its picks and drops a read that a newer pick has replaced. Before, a
  slow older picture was stored last and Save sent it.
- `tests/encode-failures.ts`: two cases hold back the first picture, one per artwork mode.

<!-- page -->
- Fixed: Picking a second character picture right after the first could save the first one, even after the second had loaded. The newest one now stays.
