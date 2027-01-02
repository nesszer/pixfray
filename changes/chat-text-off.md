---
bump: minor
page: Quieter overlay
---
Viewers' chat messages no longer show above their fighters unless the streamer turns them on.

- `overlayChatText` channel setting (default false), its own overlay switch in `src/served/switches.ts`. It is a new
  key, so channels saved before it start off and no stored setting is rewritten; a rollback brings the old behavior back.
- `overlayBubbles` keeps its saved value and now covers win taunts alone. `bubbles=0` in a link still hides both, and
  `chat=1` shows chat messages from the link.
- A chat line no longer takes down the chatter's win taunt while chat messages are off.

<!-- page -->
- Changed: Chat messages no longer show above fighters. Streamers can turn them back on with the Chat messages switch in the Overlay box on the mod page's Control room tab.
