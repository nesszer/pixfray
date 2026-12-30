---
bump: patch
---
People who contribute to PixFray now sign a contributor agreement first. They keep their copyright, and the owner may license their work under other terms, including commercial ones.

- `CLA.md`: the agreement. `docs/CLA_SIGNATURES.md`: who signed. `CONTRIBUTING.md` and a pull request template say how.
- `scripts/ci-all-box.ts`, `scripts/lib/cla.ts`: `box tests`, which `main` requires, is posted as a failure when a commit author or the person who opened the pull request has not signed.
