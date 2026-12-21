---
bump: patch
---
Follow-ups to the test site's devtools sprite seed (`/api/devtools/:channel/sprite`).

- `server/worker.ts`: a DELETE body over 1 KB now gets 413 `body_too_large` ("Send only {login}: the body is larger
  than 1 KB") instead of the POST's "The sprite is larger than 64 KB".
- `tests/channel.test.ts`: a seed at the channel's 300-approved cap is refused with 409 `live_limit` and leaves no
  row behind.
