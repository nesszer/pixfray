---
bump: patch
---
Repeat visits keep the served root JS modules (/hats.js, /pixels.js, /upload.js, ...) in the browser cache instead of
revalidating each one in turn.

- `vite.config.ts`, `scripts/lib/served.ts`: the build writes `<meta name="served-version" content="<hash>">` into
  every built page, the same `?v=` hash its served modules already use.
- `src/served-version.ts`, `src/ui.ts`, `src/admin/characters.ts`: the runtime loaders read that meta and request
  `/hats.js?v=<hash>`, `/pets.js?v=<hash>`, `/cosmetics.js?v=<hash>` and `/upload.js?v=<hash>`; the dev server has no
  meta and stays unversioned.
- `public/_headers`: `/:name.js` keeps the root modules 5 minutes and then a week while checking behind the page
  (not `immutable`: during a rollout the old version can answer a new `?v=` address); the
  overlay page keeps its `no-transform` rule (`/overlay` and `/overlay.html`), and `/overlay.js` joins the module
  rule.
