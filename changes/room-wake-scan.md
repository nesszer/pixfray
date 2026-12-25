---
bump: patch
---
Each room start no longer reads every profile row. The start-time balance clamp ran on every wake, so a room with N profiles read N rows per start; it now runs only while one of the two non-negative balance triggers is missing, which keeps repairing old rooms once.

- `server/balances.ts` (new): `ensureBalanceTriggers` runs the clamp only when `profiles_money_nonneg_update` or `profiles_money_nonneg_insert` is missing, then creates both triggers. `server/channel.ts` calls it in the constructor.
