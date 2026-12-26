---
bump: patch
---
A `!give` that was waiting on Twitch's live check now stops with the gifts-off reply if a mod turns `giveEnabled` off during that wait. The switch was read only before the wait, so the dollars still moved.

- `server/room-economy.ts`: `give` reads `giveEnabled` again inside the transaction and returns `give_off`.
- `tests/channel-chat.test.ts`: a give that is still waiting stops when gifts go off, and keeps paying while they stay on or go off and back on.
- `docs/CONTRACTS.md`: the `!pay` refusal order says the switch is checked again after the live check.
