---
bump: patch
---
Test cleanup: removes filler from the test files and helpers (unused code, duplicate checks, a self-comparing assert and a few comments) and makes the bot check-in test assert bob's replies on streams 4 and 6. No server code changed.

- `tests/agent-rules.test.ts`: the `--update` test seeds its repo through a shared `writeRepo` helper that `lint()` also uses.
- `tests/chat-budget.test.ts`: a `restartOf` Proxy replaces the `as` cast that simulated a restart.
- `tests/dedupe.test.ts`: `rowsOf` takes the SQL handle directly; the unused `rows` const is gone.
- `tests/auth-scale.test.ts`: drops the `shardOf` self-comparison; the recorded-shard asserts already check stability.
- `tests/channel-chat.test.ts`: retitles the legacy-hints test to match what it checks and drops the trailing `!checkin` reply check, which the longer check-in case covers.
- `tests/channel-bot.test.ts`: drops the `!give` dollars check; the `!fray spar` line stays.
- `tests/channel-loot.test.ts`: retitles the Twitch-refusal test to "stays pending and holds the next drop" and drops its retry block.
- `tests/channel-shop.test.ts`: drops the `!stats` notice checks and a repeated "deleted profile" purchase check.
- New `scripts/lib/git-env.ts` (`gitFreeEnv`), used by `tests/strict-check.test.ts` and `tests/deploy.test.ts`, which each had a copy.
- New `scripts/lib/free-port.ts` (`freePort`), used by `tests/chrome.ts` and `scripts/build-thumbs.ts`, which each had a copy. Behaviour change: the shared probe rejects when it cannot listen, where the `tests/chrome.ts` copy did not handle that error.
- `scripts/lib/staging-check.ts`: exports `jsonOf`, moved from `tests/staging-check.ts` and `tests/prod-check.ts`, which both import it now.
- `docs/DEVELOPMENT.md`: names the shared `gitFreeEnv` module.
- `tests/dev-api.test.ts`: the backup-flow double is one `flowStub` that records what `create` receives; the pull-request helper calls the module's `pullAnswer`; one duplicated comment is gone.
- `tests/hardening.test.ts`: the worker-fakes imports are one line; the unread request log in the in-memory auth setup is removed.
- `tests/loot.test.ts`: `noRecolor` omits `recolorPrice` from `PRICES` instead of copying the other seven prices.
- `tests/overlay.test.ts`: one `channels()` helper parses the hex channels for both `luminance` and `hue`, which lose their own casts.
- `tests/security.test.ts`: `environment()` no longer returns its unused `ctx`.
- `tests/sentry.test.ts`: a `liveWarm` helper replaces five of the `devLive` and `warmUp` pairs.
- `tests/overlay-bench.ts`: the `--height` option is removed; the viewport height is fixed at 1080 px.
- `tests/intro-load.ts`: an `openAt1440` helper builds the context, page and error list for the three checks.
- `tests/ui.ts`, `tests/channel-room.ts` and other test helpers: test-only edits.
