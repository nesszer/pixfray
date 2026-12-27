---
bump: minor
---
Fixes from the page audit (bugs 33 to 38).

- `src/admin/state.ts`: a live snapshot that connects or disconnects chat now updates `chatStatus`, which the mod page reads first, and reloads at once. A failed leaderboard read keeps the rows already on screen instead of clearing them.
- `src/dev.ts`: the promote form trims its inputs and refuses a PR number that is not a whole number of 1 or more, or a percentage outside 1 to 100, before it asks to confirm.
- `src/fighter3d.ts`: the rival fighter no longer collapses on the first duel frame. It stands apart and faces the viewer's fighter before the command, and stays until the winner is called. The gather-in ramp is gone.
- `src/intro/main.ts`: a fighter with no sprite cells is skipped instead of crashing the intro.
- `src/served/overlay-sync.ts`: a missing revision no longer becomes 0 for the arena; the metadata or snapshot revision is used, else the old value stays.
