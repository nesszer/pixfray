---
bump: patch
---
The mod page stops rebuilding hidden or unchanged tables on every live snapshot, and the Characters tab builds its approved viewer sprite list only when opened, 50 rows at a time.

- `src/admin/rules.ts`: the version history redraws only when a version or a name in it changes.
- `src/admin/arena.ts`: Ranks and Crown race redraw only on a new list and while their own section is open.
- `src/admin/characters.ts`, `src/admin.ts`: the page load fetches only the pending sprite count; approved sprites load when Characters opens, in 50-row chunks with Show more.
