---
bump: minor
page: Fight line timeouts
---
A queued fight that ran out of its 2 minutes left the line silently, so the challenger kept waiting. The bot now says so.

- `server/game.ts`: a queue entry that only ran out of time adds a `queue_expired` event; one dropped for another reason
  (duels or bot off, chat gone, a fighter removed) still adds nothing. `queueNextAt` also returns an entry's
  `expiresAt`, so the alarm wakes at the 2 minutes instead of at the next unrelated wake.
- `server/fight-queue.ts` (new): the line's limits and which entries are dead, moved out of `server/game.ts`.
- `server/replies.ts` (`chatEventText`), `server/room-bot.ts`: the line, said once, under the reply cap.
- `server/channel.ts` (`unsaidSince`): a page read that noticed a timeout before the alarm did used to swallow its line,
  for an expired challenge too. The alarm now runs at once and says it.

<!-- page -->
- New: if a waiting fight can't start within 2 minutes, the bot tells the challenger to try again.
