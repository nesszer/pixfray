---
bump: patch
---
A pull request merges only after its last commit passed every box test.

- `scripts/ci-all-box.ts` posts its result on the commit on GitHub as `box tests`, which `main` requires. A commit that
  already passed is not tested again; a second run only posts the pass.
- `tests/pass-record.test.ts` finds Bun's own path, so a wrapper named `bun` on PATH no longer makes it loop forever.
- `docs/DEVELOPMENT.md` and `docs/LIVE_FIX.md` say when to run it.
