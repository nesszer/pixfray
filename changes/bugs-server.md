---
bump: patch
---
Server fixes from the slop audit: a failed point reward is undone, a degraded answer is not kept at the edge, and a few error paths give their budget back.

- `server/dedupe.ts`, `server/chat-budget.ts`, `server/channel.ts`: a command that fails after its message is claimed gives its slot back to the chatter and channel day budgets (`releaseCommand`); `releaseMessage` returns the day count only for a message counted today.
- `server/discord.ts`, `server/feedback.ts`, `server/sentry.ts`: pings held back for a post that wasn't sent go back to the limiter (`giveBack`).
- `server/sprites.ts`: a sprite redraw whose quota answer isn't JSON is a 502 `ai_failed`, and a refused or failed quota refund is logged.
- `server/worker.ts`: a point reward is read before it is created and is undone when the room refuses it or fails; the built-in catalog read is logged when it fails; `/api/picker` and `/api/catalog` don't store a degraded answer at the edge.
- `server/edge-cache.ts`: `store` may be a function, checked when the answer is ready.
- `server/catalog.ts`: the built-in catalog read and the `/play/` picker, moved out of `server/worker.ts` (now under its size baseline); a profile save whose avatar can't be checked because the built-in list is unreadable answers 503 `catalog_unavailable`, not `unknown_character`.
- `server/upgrades.ts`: a non-string `hat` in a profile save is `invalid_profile`, not `hat_locked`.
- `docs/CONTRACTS.md`: the rows for those answers.
