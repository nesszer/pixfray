---
bump: patch
---
Chat no longer drops when Twitch's subscription list is long. The hourly check read only the first 10 pages of the
app's chat subscriptions, so a channel further down the list looked missing: its chat disconnected and any open duel
was cancelled. Now a channel that isn't in a list that was cut off is left as it is.

- `server/eventsub.ts`: `listChatSubscriptions` reports whether it read the whole list; `checkChatSubscription` answers
  `null` (no change) for a channel not found in a cut-off list.
