---
bump: minor
page: Stream setup
---
Stream setup now walks a streamer through three steps in order, one open at a time, and the steps turn Done by themselves.

- `admin/index.html`, `src/admin/stream.ts`, `src/admin.ts`: the bot step comes first, then the overlay, then the moderators. One step is open at a time; finished steps fold to one line with a Show button, and the step you opened stays open through the 10 second refresh. "Next:" points at the first step not done.
- `src/admin/stream.ts`, `src/served/overlay-welcome.ts`: the overlay step is Done once any overlay has connected. While waiting it says "Waiting for OBS"; when OBS connects it says "It's working, look at OBS" or "OBS is connected.", and a short welcome fight plays once per channel, on its first overlay. A channel that already has saved fighters skips it.
- `src/admin/stream.ts`: two or more connected overlays show a Check badge with the real count; three or more say PixFray was added more than once.
- `admin/index.html`, `src/obs-link.ts`, `src/setup.ts`: the overlay settings sit in one closed "Overlay settings" box. Only the open live overlay link carries `preview=1`.
- `src/admin.ts`, `src/admin/stream.ts`: the bot joins chat at sign-in when Twitch allowed it, and its step says "It joined when you signed in." If that join fails, the bot step opens with Connect chat ready.
- `public/dashboard.css`: folded step layout; it wraps at 390 px without overflow.

<!-- page -->
- New: Stream setup runs in order: add the PixFray bot, add the overlay to OBS, then let your moderators help. The bot joins your chat at sign-in when Twitch allowed it. Finished steps fold to one line. The overlay step tells you when OBS connects, and a new channel gets a short welcome fight on stream. Two overlays show a warning about adding PixFray twice.
