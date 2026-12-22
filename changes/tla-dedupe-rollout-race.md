---
bump: patch
---
A late Twitch retry that keeps its timestamp can no longer run a room command twice, and a rollout says out loud when
it cut another session's deploy out of traffic. `!sentry` runs in the Worker before the room's dedupe, so a retry can
still repeat it, as before. Both came from a model check of the dedupe windows and the rollout guard.

- `server/dedupe.ts`: a message id is now remembered from the message's own Twitch timestamp, the number
  `server/eventsub.ts` checked, instead of from when the room received it, and the window is
  `EVENTSUB_DEDUPE_MS` = `EVENTSUB_MAX_AGE_MS` + `EVENTSUB_CLOCK_MARGIN_MS` (11 minutes) with a stated one-minute margin
  for the room's clock and hop. Both limits are exported so `server/eventsub.ts` reads them instead of its own numbers.
  An id used to be forgotten 10 minutes after the first delivery, while a redelivery can legally arrive later than that,
  so a late retry replayed the command. The takeover and the sweep now forget an id only strictly past the window, so
  they never disagree with each other about a row on the boundary; the window ends a margin after the Worker's, not on
  the same millisecond, and it assumes a retry keeps the original timestamp. A retry stamped fresh is covered by the
  game's own `appliedMessageIds` list, which guards only the reducer commands (`!fight`, `!accept`, `!decline`,
  `!rematch`) - `!fray`, `!give` and `!pay` run through `QUICK_COMMANDS` and stay exposed to one
  (`docs/CONTRACTS.md` §4 step 5).
- `scripts/lib/rollout.ts`: `raceAfterCreate` and `restoreCommand` read the deployments list again after a split's
  create. `workers deployments create` takes no expected-deployment precondition, so the check before it can narrow the
  race window but not close it; a deployment that lands inside it is now named, with the command that puts it back.
  `ourDeploymentId` works out which deployment the create made by matching the versions and message it sent, and the
  restore line says which deployment to see still-newest in `rollout status` before running it. That after-image comes
  from `readDeployments`, which takes the `cf` call and answers a failed read or unreadable output with nothing, so the
  rollout reports an unverified create instead of ending on a "deployments list failed" line.
