---
bump: patch
---
The home page draws its first 3D scene sooner on slow connections and slower phones.

- `src/start-scene.ts`: loads and builds only the first scene's two hosts before the first drawing, then loads the rest and builds one fighter per idle slice, finishing the cast near the scroll first; a scene waits until its cast is ready.
- `start/index.html`, `src/intro/back.ts`: the video poster loads only when the video is within about a screen, with a `<noscript>` video carrying the poster when JavaScript is off.
- `src/dom.ts`: `h` and `$` moved out of `src/ui.ts` (re-exported there) so the start page no longer loads the hats, pets and cosmetics scripts.
