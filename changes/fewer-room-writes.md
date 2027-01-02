---
bump: patch
---
Fewer SQLite rows written per room, for the Free plan's daily rows-written limit.

- `server/tracker.ts`: `count()` no longer auto-flushes `daily_stats` after 30 s; `SETTLE_MS` is 5 min, so a busy room saves counters once per 5 min instead of every 10 s. Alarms still flush on every non-burst run; a burst saves at most once per 5 min.
- `server/channel.ts`, `server/tracker.ts`: `noteAlarm` takes `store = true`; a parked room's hourly `chat_check` run and its next `set chat_check` trace go to Workers Logs only. Non-parked live checks and errors are still stored.
