---
bump: patch
---
The browser and staging tests drop checks that could never fail or that another test already covers, and fixed waits became waits for the real event.

- `tests/smoke.ts`: no longer opens a real Twitch chat connection. It checks the socket address, the chat handshake and that the page's security policy lets the socket open, with Twitch blocked.
- `tests/e2e-local.ts`: waits for the first snapshot, drawn frames and an idle network instead of fixed times, and the duel uses shorter cooldowns. The rematch, busy player and repeat strike refusals are covered by `tests/game.test.ts`.
- `tests/staging-check.ts`: asks the bot for `!wallet` only. The other bot replies are covered by the unit tests.
- `tests/upload-workerd.ts`: one repeated profile save is gone.
