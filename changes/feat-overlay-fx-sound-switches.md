---
bump: minor
---
Two more overlay switches beside chat bubbles, so a streamer turns hit effects and duel sounds on the website instead
of in the OBS link: **Hit effects** (`fx=off`) and **Duel sounds** (`sound=1`), both on the "Add the overlay to OBS"
step of the Stream setup tab and on the Rules tab. Open overlays follow them from their next snapshot, with no new
link. Duel sounds is the first opt-in switch: a link that already has `sound=1` keeps its sounds even after the switch
is turned off, and turning the switch on plays them for a link that never mentioned sound.

- `src/served/switches.ts`: `overlayFx` and `overlaySound` entries, and each entry now carries its own `defaultOn`
  plus the link value that settles it, so `switchOn` covers both directions (either source off hides bubbles and
  effects; either source on plays sounds). `settingOn` is how a mod page reads an unset switch, so both tabs show the
  same state the overlay renders.
- `overlayFx` (default true) and `overlaySound` (default false) channel settings in `server/model.ts` and
  `server/game.ts`.
- `src/served/overlay-stage.ts`: the link's `fx` and `sound` values join the `switches` record instead of their own
  constants; `src/served/overlay-fx.ts` and `overlay.ts` read `switches.overlayFx` and `switches.overlaySound`, so
  turning effects off stops drawing new glows, sparks, shakes and push-ins and turning sounds off starts no new blip.
