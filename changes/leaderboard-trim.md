---
bump: patch
---
The leaderboard API sends only the fields its clients read, cutting the response about four times smaller.

- `server/room-routes.ts`: `GET /leaderboard` maps each row to `userId`, `username`, `displayName`, `color`, `avatar`, `elo`, `wins`, `losses`, and `dollars` only with `?private=1`.
- `docs/CONTRACTS.md`, `tests/*`: contract and tests for the trimmed shape.
