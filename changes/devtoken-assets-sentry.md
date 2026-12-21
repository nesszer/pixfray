---
bump: patch
---
The test site's dev token no longer acts as the owner on `/api/sentry/*`: nothing sends it there, so it now gets
401 like any signed-out caller. On `/api/assets/*` its writes go through `DEV_TOKEN_ALLOWED` like `/api/dev` and
`/api/admin`: `POST` and `DELETE` (the bulk uploads in tests/upload-workerd.ts) still work, any other method gets
403 `dev_token_not_allowed`, and reads are unchanged.
