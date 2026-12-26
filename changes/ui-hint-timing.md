---
bump: patch
---
The home page test no longer fails now and then on a slow box. The "Type a message first." hint hides itself after 2.6 s, and the test read it after the click had returned, which can be later than that. The page now records at the submit whether the hint shows.

- `tests/ui.ts`: the empty-box check of the home page.
