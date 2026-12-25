---
bump: patch
---
The dev server works in a fresh clone or worktree: without a `.dev.vars`, `/api/health` answered 503 until someone made one by hand.

- `scripts/lib/dev-vars.ts`, `vite.config.ts`: starting the dev server writes `.dev.vars` with random throwaway values when there is none. An existing file is never changed; builds and previews write nothing.
- `AGENTS.md`, `README.md`, `docs/DEVELOPMENT.md`: the hand-made step is gone.
