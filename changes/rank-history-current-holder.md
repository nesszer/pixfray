---
bump: patch
---
A login's rank history shows the account that holds it now.

- `/api/dev/ranks?user=<login>` no longer mixes in rows from an earlier account that used the same login.
  Looking up by user id is unchanged.
