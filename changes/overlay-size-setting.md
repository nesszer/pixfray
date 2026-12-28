---
bump: minor
page: Live fighter size
---
The fighter size moves from the OBS link to a channel setting, `overlaySize` (24 to 96, default 60). Streamers and mods can resize fighters live from the mod page while the overlay is open. A link with a valid `size=` keeps that size; a link without one follows the channel setting within seconds, with no reload. A `size` that is present but not a number counts as absent.

- `server/model.ts`: `overlaySize` in DEFAULT_CONFIG.
- `server/game.ts`: `overlaySize` in CONFIG_CHECKS, rejected as `invalid_config_overlaySize` when out of range.
- `src/parse.ts`, `src/served/parse.ts`: parse `overlaySize` from the page and the overlay snapshot.
- `src/served/text.ts`: `DEFAULT_SIZE`, `parseSize` and `effectiveSize` resolve the link's `size=` against the channel setting (clamped 24..96, default 60).
- `src/served/overlay-stage.ts`: `size` is a live value; a setter updates it, re-clamps x, trims the stage cap and redraws.
- `src/served/overlay-duels.ts`: meet points of a running duel are re-fitted in place, without restarting the duel.
- `src/served/overlay-welcome.ts`: welcome zoom refreshes on a live change.
- `src/served/overlay-sync.ts`: applies `overlaySize` from each snapshot.
- `src/obs-link.ts`: `overlay` and `drop` now use `/o/<channel>` (redirecting with `arena=1` and no `size=`), while `preview` and `demo` keep `/overlay.html` with `arena=1` (and `demo` keeps `size=`).
- `src/setup.ts`, `admin/index.html`, `public/dashboard.css`: the Character size slider and Small / Medium / Large tiles save the channel setting; Medium is 60 px.
- `src/admin/arena.ts`, `src/admin/picks.ts`, `src/admin/chat-lines.ts`: the slider and tiles save through the same path as the other picks, and the live refresh does not move the slider while it is being used.

<!-- page -->
- Changed: Character size on the mod page's Stream setup tab now saves for the channel and resizes open OBS overlays within seconds without copying a new link. New overlay links no longer carry `size=`; older links that still include `size=` keep their size until copied again.
