---
bump: patch
---
Fixes from the agent-safety audit: money can't go negative, and the test tooling stops misleading agents.

- `server/room-economy.ts`: `!give` re-reads the receiver inside the transaction and answers `target_not_found` if they were removed during the Helix lookup, so the giver keeps the dollars.
- `server/channel.ts`: `profiles` gets triggers that abort any write leaving `dollars` or `style_dollars` negative; the room clamps old negative rows once on start. `alarm()` runs the tick, expired challenges, results and reminder each in its own guard and logs which one failed.
- `openLootDrop` takes a clock and opens the window when it is called; one `CHAT_BOTS` list in `server/chat-bots.ts` (the overlay keeps a copy in `src/served/chat-bots.ts`, checked equal by a test); one `MOD_BADGES` in `server/badges.ts`; EventSub dedupe uses `EVENTSUB_DEDUPE_MS`.
- `server/worker.ts`: an unexpected error is still logged when there is no execution context.
- Tooling: `scripts/doctor.ts` runs first in `check` and `test:unit`; `test:all` names a missing `.dev.vars`; `@cloudflare/vite-plugin` is pinned exactly.
