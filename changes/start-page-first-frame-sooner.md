---
bump: patch
---
The home page draws its first 3D scene sooner on slow connections and slower phones.

- `src/start-scene.ts`, `src/start-cast-build.ts`, `src/start-cast-loader.ts`: loads and builds only the first scene's two hosts before the first drawing, then loads the rest and builds one fighter per idle slice, finishing the cast near the scroll first; a scene waits until its cast is ready. Each picture is requested once. Reduced motion loads and builds the whole cast before its one still; onboarding skips guests and raiders, which it never shows.
- `src/start-pace.ts`: waits for the graphics card without freezing the page before the canvas gets its size; the hosts are built before the card gets any work.
- `start/index.html`, `src/intro/back.ts`: the video poster loads only when the video is within about a screen, with a `<noscript>` video carrying the poster when JavaScript is off.
- `src/dom.ts`: `h` and `$` moved out of `src/ui.ts` (re-exported there) so the start page no longer loads the hats, pets and cosmetics scripts.
