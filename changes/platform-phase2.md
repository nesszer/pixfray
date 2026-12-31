---
bump: patch
---
Multi-platform Phase 2: ChannelRoom's chat, live and account-age paths now go through the per-platform `ChatAdapter` instead of calling Twitch directly, and username/target parsing is platform-aware. Twitch behavior, keys and routes are unchanged; non-Twitch platforms without an adapter operation degrade safely with no Twitch Helix calls.

- `server/chat-adapter.ts`: added the Twitch adapter wrapping `sendChatMessage`, `checkChatSubscription`, `liveStream`, `accountCreatedAt`, `connectChat`, `disconnectChat` and `twitchUserId`, plus channel-routed helpers for sending, checking, live lookups and account age.
- `server/channel.ts`, `server/room-bot.ts`, `server/room-economy.ts`, `server/chat-source.ts`, `server/own-admin.ts`, `server/sentry.ts`: route per-channel Twitch operations through the channel's adapter; refuse chat connect/disconnect with a clear 400 when the platform has no chat lifecycle; own-admin opens the signed-in account's own platform channel key.
- `server/platforms.ts`, `server/room-shared.ts`, `server/game.ts`, `server/replies.ts`, `server/botcommands.ts`, `server/room-routes.ts`, `server/chat-budget.ts`, `server/worker.ts`, `src/channel-param.ts`, `src/served/overlay-sync.ts`: one home for platform login/target rules (Twitch strict; Kick accepts hyphens), applied to profiles, duels, looks, chat commands and `?channel=`.
- `tests/chat-adapter.test.ts`: Twitch adapter paths, fake Kick adapter routing with no Twitch fetch, safe degradation, and hyphenated Kick duels beside Twitch rejection.
- `docs/CONTRACTS.md`: §1 platform adapter and login rules, §8 module signatures.
