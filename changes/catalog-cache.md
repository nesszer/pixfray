---
bump: patch
---
Keep the parsed built-in character catalog per isolate so catalog and picker cache misses don't re-fetch and re-parse the 780 KB `characters.json` each time.

- `server/catalog.ts`: `staticCatalog` caches successful parses in a `WeakMap` keyed on `env.ASSETS` for 5 minutes per origin; failed reads stay uncached.
- `tests/catalog-cache.test.ts`: cache hit, TTL expiry, failed read not cached, separate ASSETS bindings, changed file within/after TTL, and origins.
