---
bump: patch
---
Four small server fixes. A mod's $2,000 daily gift total now counts only the dollars the receiver's wallet takes, so a gift to a wallet near the $1,000,000 cap no longer uses up the mod's day. The PixFray bot's chat line is never cut between the two halves of an emoji. `/api/dev/code/rollback` looks up a string target only, so an array that reads as production is refused. `scripts/logs.ts` says plainly when the cf answer has no JSON instead of throwing a parse error.

- `server/room-economy.ts`: `giftDollars` records the credited dollars in `mod_gifts`.
- `server/eventsub.ts`: `botMessage` drops a lone high surrogate at the cut.
- `server/developer.ts`: `rollback` requires a string target.
- `scripts/logs.ts`: a cf answer with no JSON exits 1 with a message.
- `tests/channel.test.ts`, `tests/channel-bot.test.ts`, `tests/dev-api.test.ts`, `tests/deploy.test.ts`: one test each.
- `docs/CONTRACTS.md`: the `giftDollars` cap wording.
