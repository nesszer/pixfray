---
bump: minor
page: 3D arena home page
---
The 3D arena page is now the home page, and the example duel sits above the channel list.

- `server/worker.ts`: `/` and `/index.html` without `?channel=` serve `start/index.html` with `START_CSP`; `/play/` serves `intro/index.html` with `PAGE_CSP`; `/intro/` moves to `/`.
- `public/_headers`, `server/hosts.ts`: `/` uses `START_CSP`; the sitemap lists `/` and omits `/start/`.
- Shared headers, footers and metadata: "Pick your fighter" links to `/play/`, "For streamers" to `/start/`; `/` has site-root canonical and og metadata, `/play/` its own.
- `index.html`, `src/dashboard.ts`, `src/dashboard/picker.ts`, `public/dashboard.css`: removed the unused home `#pick` section, `pickChannel` call, 3D picker island and dead styles.

<!-- page -->
- Changed: The home page at `/` is the 3D arena with "Sign in with Twitch" and "Pick your fighter" beside it (or "Back to <channel>").
- Changed: `/play/` plays the example duel above the channel search and list.
