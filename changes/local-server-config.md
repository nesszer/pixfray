---
bump: patch
---
A local server (`bun run dev`) no longer starts with the live chat bot's settings.

- `cloudflare.config.ts`: `cf dev` is told by its mode, not by a "dev" argument the config never saw. The chat bot,
  sentry mode, loot drops, Workers AI and the other cloud bindings are off there. A build or deploy with
  `--mode development` now fails instead of dropping them.
