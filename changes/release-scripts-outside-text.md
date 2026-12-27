---
bump: patch
---
The release scripts now refuse a linked or folder entry in `changes/` that is named like a fragment, and print the
error with control codes escaped. `release:cut` writes nothing when it refuses. The dry run prints the CHANGELOG entry
with control codes escaped too. The deploy guard and `devtools` error bodies and `logs` cf errors also print outside text escaped. A
deploy reads a version's `cloudflare.config.ts` from git only when its commit is a plain hex sha.

- `scripts/lib/changes.ts`: `pendingFragments` throws on a non-regular `.md` entry.
- `scripts/cut-release.ts`, `scripts/deploy.ts`, `scripts/devtools.ts`, `scripts/logs.ts`: outside text goes through `terminalSafe`.
- `scripts/lib/deploy.ts`: `liveConfigAt` checks the sha before `git show`.
