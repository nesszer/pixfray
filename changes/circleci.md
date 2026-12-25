---
bump: patch
---
Pull request checks run on CircleCI; deploys stay on GitHub Actions.

- `.circleci/config.yml`: format, lint, types, unit tests, a production build, the dependency audit and the secret scan in one job, with no secrets. Node, Bun and gitleaks are pinned by digest or checksum.
- `.github/workflows/ci.yml`: the same steps, now only for pull requests from forks and manual runs.
- `tests/toolchain.test.ts`, `tests/dev-release.test.ts`: the CircleCI Bun version follows `packageManager`, and the job keeps every check.
