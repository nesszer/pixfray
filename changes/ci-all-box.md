---
bump: patch
---
`bun run ci:all:box` runs everything a pull request needs on cloud boxes, with one command.

- `scripts/ci-all-box.ts`: `ci:box`, `test:all:box` and `test:ui:box` side by side, one result for the commit.
- `tests/twitch-loop.ts` (sign-up to the first answered `!fray`, with a stand-in for Twitch) is now part of `test:all` and
  `test:all:box`. Its address rule has no port, so it works in Blood Browser too.
