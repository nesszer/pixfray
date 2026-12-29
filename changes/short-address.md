---
bump: patch
---
The overlay gets a short address, `/o/<channel>`. The mod page still copies the long link; it starts handing out the short one in a later release, so a copied link works on every version that is live at the time.

- `public/_redirects`, `public/_headers`: `/o/<channel>` redirects to `/overlay?channel=<channel>&arena=1`, with noindex headers.
- `tests/staging-check.ts`: follows the short address on the test site.
