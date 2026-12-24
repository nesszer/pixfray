---
bump: minor
page: Set up your way
---
The setup step "Add the overlay to OBS" now has four quick picks: character size, duel sounds, whether the bot posts by itself (loot drops and the !fray reminder), and whether the bot replies with full or compact lines. Later, change the size under Stream setup, Overlay settings, and the rest on the Rules tab (Chat bot, Loot drops, Overlay). Compact replies (`botCompact`) are off by default, so existing channels keep their lines.

New channels start "Lively": loot drops every 15 minutes and the !fray reminder every 30 minutes. Channels that already have settings keep them.

Loot drops now run on every channel with the bot (`LOOT_CHANNELS` set to `"*"`). A saved custom command named !loot or !drop still wins over PixFray's.

- `server/model.ts`, `server/game.ts`: the `botCompact` setting and the new-channel defaults.
- `server/loot.ts`, `server/replies.ts`: compact lines and `lootRuns`, the one check for "does loot run here".
- `site.config.js`: loot on every channel.
- The bot opens no drop and posts no loot summary or reminder on a channel that is turned off, and opens no drop where a saved !loot answers.

<!-- page -->
- New: four quick picks in the OBS setup step: character size, duel sounds, bot posts by itself, bot replies.
- New: compact bot replies, short chat lines with just the result (Rules tab, Chat bot).
- Changed: loot drops run on every channel with the bot. New channels start with a drop every 15 minutes and the !fray reminder every 30 minutes.
