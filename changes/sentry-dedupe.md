---
bump: patch
---
A redelivered `!sentry` no longer runs twice. A late copy of `!sentry off` could undo a newer `!sentry on`, and every copy
sent another Discord notice.

- `server/worker.ts`, `server/room-routes.ts`: the room claims the chat message id (`sentry:<id>` in `eventsub_seen`)
  before `POST /sentry/settings` changes anything, and a repeat gets no Discord answer. A change that
  fails to save gives the id back. This covers the status and usage
  answers too. The id travels in the query, so a room still on the previous version keeps taking the command during a
  gradual rollout.
- `server/eventsub.ts`: `SentryCommand` carries the chat message's id and Twitch timestamp.
