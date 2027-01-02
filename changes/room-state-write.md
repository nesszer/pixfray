---
bump: patch
---
Room state writes and chat normalization do less work per chat line.

- `server/config-normalize.ts`, `server/game.ts`: `normalizeConfig` now spreads the default config and abilities instead of cloning them (moved to its own module); `reduceGame` takes a `normalized` flag to skip re-normalizing a state the room already normalized; `normalizeFreshGameState` normalizes freshly parsed stored text without a clone.
- `server/channel.ts`, `server/room-schema.ts`: `writeState` caches the state rebuilt from the parsed saved document instead of normalizing the pre-write object; `takeState` returns the cached normalized state to the single transaction writer in `advance`; channel schema helpers moved out to keep the file under its size baseline.
- `server/room-bot.ts`: `processChatMessage` uses `takeState` and the normalized reducer path.
