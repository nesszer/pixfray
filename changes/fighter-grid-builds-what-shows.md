---
bump: patch
---
The fighter page's character grid builds only the tiles it shows (12 plus the picked one while collapsed) and builds the rest in short slices on "Show all", a group change or the first search, so a channel with hundreds of characters loads and filters faster.

- `src/dashboard/fighter.ts`: lazy sliced grid building, keeping catalog order, search over all names and the picked tile present.
- `src/dashboard/char-grid.ts`: pure group, match and first-tile rules.
