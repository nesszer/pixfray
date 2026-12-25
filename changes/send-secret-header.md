---
bump: patch
---
Second step to keep the internal secret out of Workers Logs: new log entries hide its value.

- `server/internal-key.ts`: the Worker and the daily backup send the secret as `X-Mini-Internal-Secret`. Rooms and AuthStore have taken that name since 0.34.2 and still take `X-Mini-Internal`. Don't roll back past 0.34.2 from here.
