---
bump: patch
---
The mod page skips redrawing the Players and Rules tables while those tabs are hidden, then draws them when the tab opens.

- `src/admin/state.ts`: one `tabShown` check for hidden tabs; `selectTab` draws the waiting tables once the tab shows.
- `src/admin/arena.ts`: Players rows, Ranks and the Crown race wait for their tab.
- `src/admin/rules.ts`: Version history waits for the Rules tab.
