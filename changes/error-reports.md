---
bump: patch
---
Unexpected server errors reach Sentry, so they are seen without reading the logs.

- `server/error-report.ts`: sends the scrubbed message, stack and path through `@sentry/core`, at most once per 10
  minutes for the same error on the same path and 20 an hour per isolate. `logRoomError` and `logWorkerError` call it.
- `server/channel.ts`: an alarm error outside the guarded steps is now logged before it is thrown on.
- `site.config.js`: `errors` holds the public DSN per environment (`ERROR_DSN`); a local server sends nothing.
- `privacy/index.html`: says what an error report contains.
