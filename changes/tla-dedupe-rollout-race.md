---
bump: patch
---
One Twitch message can no longer run its command twice, and a rollout says out loud when it cut another session's
deploy out of traffic. Both came from a model check of the dedupe windows and the rollout guard.

- `server/dedupe.ts`: the message-id window is `EVENTSUB_DEDUPE_MS` = `EVENTSUB_MAX_AGE_MS` + `EVENTSUB_MAX_SKEW_MS`
  (11 minutes), and both limits are exported so `server/eventsub.ts` reads them instead of its own numbers. An id used
  to be forgotten 10 minutes after the first delivery, while a redelivery stamped up to a minute in that delivery's
  future is still accepted then, so a late retry replayed the command. The takeover and the sweep now forget an id only
  strictly past the window, which is exactly where the Worker's timestamp check starts refusing.
- `scripts/lib/rollout.ts`: `raceAfterCreate` and `restoreCommand` read the deployments list again after a split's
  create. `workers deployments create` takes no expected-deployment precondition, so the check before it can narrow the
  race window but not close it; a deployment that lands inside it is now named, with the command that puts it back.
