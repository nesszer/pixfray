---
bump: minor
---
Overlay switches: overlay features a streamer turns on or off on the website instead of in the OBS link, so the link
stays short. The first one is chat bubbles (chat messages and win taunts over fighters), until now only `bubbles=0`
in the link. The switch sits in the "Add the overlay to OBS" step of the Stream setup tab, and mods get the same
setting on the Rules tab. Open overlays follow it from their next snapshot, with no new link; an existing link with
`bubbles=0` keeps bubbles hidden.

- `src/served/switches.ts`: `OVERLAY_SWITCHES`, the one list the overlay, both mod-page tabs and the page parsers
  (`src/parse.ts`, `src/served/parse.ts`) read, and `switchOn` (either the link or the channel setting off wins).
  A new switch is one entry there plus its `DEFAULT_CONFIG` and `CONFIG_CHECKS` lines (typecheck fails if either is
  missing or extra); then the code that acts on it, its row in `docs/CONTRACTS.md` §7 and its line in `tests/ui.ts`.
- `overlayBubbles` channel setting (default true) in `server/model.ts` and `server/game.ts`.
- `src/served/overlay-stage.ts`, `overlay-sync.ts`, `overlay-duels.ts`: a live `switches` value updated from each
  snapshot; turning bubbles off clears any bubble already showing (`src/served/overlay-bubbles.ts`).
