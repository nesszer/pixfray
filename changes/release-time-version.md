---
bump: patch
---
The version bump moves to release time, so parallel pull requests stop conflicting on the version lines. A PR adds
one fragment file in `changes/`; `bun run release:cut` rolls every fragment into `package.json`, this file,
`changelog/index.html` and `server/release.ts`, bumps the version once and deletes the fragments (docs/LIVE_FIX.md
"Versions").

- `scripts/lib/changes.ts`: `parseFragment` (front matter `bump: patch|minor`, optional `page:` with
  `<!-- page -->` items), `nextVersion`, `cutRelease`, `consistencyProblems` (the agreement checks
  `tests/changelog.test.ts` runs on the repo and on a cut) and `pendingFragments(dir)` for a later production
  deploy guard.
- `scripts/cut-release.ts` (`bun run release:cut`, `--dry-run`, `--date YYYY-MM-DD`): refuses with no fragments or a
  dirty tree; never commits, pushes or deploys.
- `tests/changelog.test.ts`: every fragment in `changes/` parses; a minor cut with a page fragment and a patch-only
  cut both give files with no disagreement.
