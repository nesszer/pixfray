---
bump: patch
---
Rank history looked up by login scans `rank_log`; add a username index so it reads only that login's rows.

- `server/ranklog.ts`: `rank_log_username(username COLLATE NOCASE, at DESC, id DESC)`, wrapped in try/catch like `profiles_rank` so a daily-write-limit refusal does not block room startup.
- `tests/ranklog.test.ts`: login lookup plan and tie/case/freed-login ordering.
