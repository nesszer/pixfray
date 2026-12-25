---
bump: patch
---
All the pull request checks run with one command on a cloud box.

- `bun run ci:box` (`scripts/check-box.ts --ci`): format, lint, types, unit tests, build and audit on the box, and a
  secret scan of the branch's history here. It refuses uncommitted changes.
- `bun run check:box` no longer falls back to this machine when a box starts with a broken `.git`.
