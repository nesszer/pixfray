---
bump: patch
---
A plain chat line on a signed-up channel no longer costs an AuthStore request. The bot only acts on lines that start with `!`, and any other line got a 204 whether the channel was on or not, but the Worker first asked AuthStore whether it was on whenever its one-minute copy was missing. Per such line: 1 AuthStore request before, 0 after, counted in a unit test. That is at most one request a minute per channel and isolate; how many isolates serve one chat is not measured. Risk: low.

- `server/eventsub.ts`: a plain line the bot reads is answered before the channel check. Commands, sentry channels and channels read as the broadcaster keep the old order.
- `docs/CONTRACTS.md`: section 4 on plain lines.
- `tests/fewer-trips.test.ts`: counts the reads for plain lines and commands, and covers channels that are off.
