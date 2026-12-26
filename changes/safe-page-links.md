---
bump: patch
---
Page links built from server answers are only shown as links when they are web addresses.

- `src/safe-href.ts`: `webHref` allows https, and plain http only on the page's own origin; anything else (javascript:, data:, vbscript:, empty or non-text values) shows as text.
- `src/dev.ts`: the runs table and the open-pull-request message use `webLink`.
- `src/admin/channel.ts`: the channel point rewards sign-in button is hidden when the server's address is not a web address.
