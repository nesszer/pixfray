---
bump: patch
---
The admin-page browser test expects six rule groups on the Rules tab: the Overlay group (the overlay switches, added
in 0.19.0) always shows.

- `tests/ui.ts`: the visible group count is 6.
