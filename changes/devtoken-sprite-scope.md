---
bump: patch
---
The test site's dev token no longer acts as the owner on every route. It is the owner only on `/api/dev/*`,
`/api/admin/*`, `/api/sentry/*` and `/api/assets/*`; elsewhere it signs nobody in, so it can't upload or approve a
viewer sprite, save a profile or buy.

- `server/worker.ts`: `DEV_OWNER_PATHS` limits where the token's owner identity applies.
- `tests/worker.test.ts`: the token gets 401 on `/api/sprite`, `/api/sprites`, `/api/profile` and `/api/shop`, and
  still works on `/api/admin` and `/api/dev`.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the routes the token reaches.
