---
bump: patch
---
Git hooks now run from a folder inside the git directory, so a branch that adds a hook file to `.githooks/` cannot run it on checkout.

- `scripts/install-hooks.ts`: points `core.hooksPath` at `<git dir>/pixfray-hooks/`, which holds two shims (`pre-commit`, `pre-push`) that run the checked-out `.githooks/` scripts. A failed step prints one line and leaves the setting unchanged.
- `tests/install-hooks.test.ts`: runs the hooks in temp repos, including a linked worktree and a branch that adds hook files.
- `docs/DEVELOPMENT.md`: where the hooks folder is and why.
