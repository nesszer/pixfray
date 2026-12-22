---
bump: patch
---
Format, lint and type checks now run on Bun 1.5.0's built-in tools, which are faster and use less memory. Tests, the
build, deploy and the other scripts stay on Node.

- `package.json`: `bun fmt`, `bun lint`, `bun check`; `packageManager` pins `bun@1.5.0`; `oxfmt`, `oxlint` and
  `oxlint-tsgolint` removed.
- `.github/workflows`, `scripts/check-box.ts`: use the same Bun version.
- `tests/toolchain.test.ts`: fails when a pin drifts or an old tool comes back.
