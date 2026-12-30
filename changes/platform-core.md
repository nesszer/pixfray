---
bump: patch
---
Behind-the-scenes groundwork for supporting streaming platforms besides Twitch: platform-aware channel keys and user ids, an `ENABLED_PLATFORMS` switch, cross-platform access isolation and a normalized chat-event adapter. Twitch keys, sessions, rooms and behavior are unchanged, and no platform besides Twitch is enabled yet.

- `server/platforms.ts`: canonical keys (`<login>` for Twitch, `<platform>:<slug>` otherwise), prefixed non-Twitch user ids, per-platform capability flags and `isPlatformEnabled`.
- `server/chat-adapter.ts`: `NormalizedChatEvent` and `toRoomBotMessage`, which turns a platform event into the `BotMessage` the room already reads.
- `server/auth.ts`, `server/channels.ts`, `server/access.ts`, `server/request-auth.ts`, `server/channel.ts`, `server/worker.ts`: platform-aware channel records, broadcaster and owner checks, cross-platform write refusal, disabled-platform 403s, and Twitch-only guards for Helix account-age and chat-subscription checks.
- `docs/CONTRACTS.md`: §1 conventions and §2a registry notes for platform keys and the feature switch.
