---
bump: patch
---
Overlay-key hardening: the channel's overlay key is returned only to its broadcaster or the site owner (not moderators), can be rotated with the `rotateOverlayKey` admin action so old copied links stop being trusted, and live upgrades use a short per-isolate key cache with a 64-hex shape check so anonymous attempts do not read AuthStore on every request.

- `server/overlay-key.ts`: per-isolate cache (5 min present, 30 s absent), shape check before reads, compare-and-set first creation, `rotateOverlayKey`.
- `server/worker.ts`: `overlayKey` only for broadcaster/owner; new broadcaster/owner `rotateOverlayKey` action.
- `docs/CONTRACTS.md`: admin view, action row and `overlaykey:` record notes.
