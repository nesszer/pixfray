---
bump: minor
page: Kick support
---
PixFray now supports Kick channels alongside Twitch. Streamers can sign in with Kick, connect Kick chat through webhooks and use the overlay, while viewers can save fighters and duel on Kick channels. Kick stays off until it is configured and enabled, and Twitch behavior is unchanged.

- `server/kick.ts`, `server/kick-auth.ts`, `server/kick-parse.ts`, `server/kick-webhook.ts`, `server/sign-up.ts`, `server/chat-adapter.ts`, `server/chat-source.ts`, `server/chat-alarm.ts`: Kick OAuth 2.1 PKCE sign-in, sealed broadcaster and app tokens with concurrent refresh rotation, Kick chat webhook signature checks and command handling, bot replies, subscription checks and pause/resume sync.
- `server/worker.ts`, `server/developer.ts`, `server/env.ts`, `server/channels.ts`, `server/access.ts`, `server/platforms.ts`: Kick routes, platform gating, admin fields and diagnostics.
- `src/platform-ui.ts`, `src/start.ts`, `src/start-onboarding.ts`, `src/start-pact.ts`, `src/start-turnstile.ts`, `src/dashboard/save.ts`, `src/dashboard/picker.ts`, `src/admin.ts`, `src/admin/stream.ts`, `src/admin/arena.ts`, `src/admin/channel.ts`, `src/admin/state.ts`, `src/served/overlay.ts`, `src/served/overlay-sync.ts`, `src/served/text.ts`, `src/ui.ts`: Kick sign-in buttons, Kick channel pages, wrong-platform notices, Kick mod page wording and setup, and overlay support.
- `tests/kick.test.ts`, `tests/kick-auth.test.ts`, `tests/kick-webhook.test.ts`, `tests/kick-admin.test.ts`, `tests/kick-ui.test.ts`, `tests/ui.ts`: unit and browser tests for Kick, using fakes with no real Twitch or Kick calls.
- `docs/CONTRACTS.md`, `docs/PAGES.md`, `docs/STREAMER_SETUP.md`, `docs/SELF_HOSTING.md`, `privacy/index.html`: Kick routes, pages, setup, self-hosting and privacy details.

<!-- page -->
- New: Kick channels: streamers can sign in with Kick, connect Kick chat and use the overlay, and viewers can save fighters and duel on Kick channels.
