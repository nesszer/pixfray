---
bump: minor
page: Show or hide overlay
---
Streamers can hide the whole OBS overlay at once from the mod page, and the overlay gets a short address.

- `src/served/switches.ts`: new first overlay switch `overlayShown` (param `show=0`, default on) hides everything
  drawn or played on the overlay while it stays connected, keeps duels, chat commands, loot and ranks working, and
  shows the present moment when turned back on.
- `src/admin/arena.ts`, `admin/index.html`: a notice above the mod page tabs while the overlay is hidden, with a
  **Show overlay** button.
- `public/_redirects`, `public/_headers`: `/o/<channel>` redirects straight to `/overlay?channel=<channel>&arena=1`
  with noindex headers.

<!-- page -->
- New: Show overlay on the mod page turns the whole overlay off and on without touching OBS. Duels, chat
  commands, loot and ranks keep working while it is hidden, and a notice above the mod page tabs reminds you it
  is off.
- New: a short overlay address, `/o/<channel>`, redirects straight to your overlay link.
