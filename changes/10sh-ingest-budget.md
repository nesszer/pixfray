---
bump: patch
---
Local bridge webhook lines go through the same chat command budget and durable dedupe as Twitch chat, stay silent when the bot is switched off, and mark local chat used so a later real chat connect never posts bridge duel results.

- `server/local-chat.ts`: ingest lines are admitted with `admitCommand` (per-chatter and 5,000/day channel caps) before any state write, released on error, and refused with `accepted:false`; quick and game commands obey `botEnabled`; local chat sets `dev_chat.used`.
- `server/ingest.ts`: passes `accepted:false` through on a refused command.
