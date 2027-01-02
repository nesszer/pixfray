---
bump: minor
---
A chat boss also comes by itself: every 45 to 60 minutes while the channel is live and at least 3 people are watching.

- `server/boss.ts`, `server/room-boss.ts`, `server/channel.ts`, `server/room-parking.ts`: a boss timer (`boss_fight.auto_at`, alarm reason `boss_auto`) beside the loot timer. It never opens during a loot drop or another boss, shares the 5-a-day limit with `!boss`, starts over after any boss, and is parked while the channel is offline.
- `server/eventsub.ts`, `server/chat-adapter.ts`: the live check also returns Twitch's viewer count.
- `src/admin/rules.ts`: the "Bosses come by themselves" switch (`bossAuto`, on by default) in the Chat boss group.
- `server/config-roles.ts`: only the broadcaster or the owner can change the two boss payouts, like the other payouts; a moderator could before.
