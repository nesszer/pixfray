---
bump: patch
---
Idle duel ticks no longer read, clone and rewrite the whole room state when nothing is due.

- `server/tick.ts`: `tickSettlesNothing` checks whether a tick has any expiry, inactivity cancel, payout, crown, respawn, stale player/lock/queue entry or terminal-history trim due.
- `server/tick.ts` / `server/channel.ts`: `idleTickOutput` returns the unchanged cached state for an idle tick before opening a transaction or reading state; due ticks keep the normal path.
- `tests/tick-fast-path.test.ts`: targeted and fuzz comparisons against the normal path, and a check that idle ticks run no SQL.
