---
bump: patch
---
Removes unused code, CSS and markup left over from earlier layouts. Nothing a player or streamer sees changes.

- `admin/index.html`, `admin/dev/index.html`: dropped the unused ids and `data-design` attributes; the upload box mount point comment now names `mountUploads()`.
- `public/dashboard.css`, `public/dev.css`: removed the unused `.grid-2`, `.grid-3`, `.toggle` and `.invite-note` rules and the `fighter-card` outline offset; `#sprite-walk-note` is now a class.
- `src/served/*.ts`, `src/intro/*.ts`, `src/rig.ts`, `src/gridcut.ts`: removed unused exports, fields, comments and the unused sound helpers.
- `src/sprite-maker.ts`: the walk reset paths share `cancelWalk()`.
- `src/autosprite.ts`, `src/dashboard/practice-view.ts`, `src/dashboard/practice.css`: removed an unused parameter, a duplicate composeLook call and a redundant practice layout rule.
- `docs/CONTRACTS.md`, `DESIGN.md`: references to removed names now name the live ones.
