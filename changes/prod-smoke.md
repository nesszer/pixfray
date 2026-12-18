---
bump: patch
---
A read-only production smoke test, `bun run test:prod`, to run after each production deploy from the deployed
commit. It checks that `/api/health` reports the expected commit and version, the main pages and their security
headers, the built-in channels, edge-cache hits on the picker and catalog, the changelog version and a static asset.

- `tests/prod-check.ts`: the checks; flags `--expect-commit`, `--expect-version`, `--no-expect` and `--version-id`
  (pins one version of a gradual deployment with `Cloudflare-Workers-Version-Overrides`).
- `scripts/lib/prod-check.ts`: `readOnlyGet`, the only request path, sends GET or HEAD only and refuses other
  origins and the dev, admin, state, live and sign-in routes; `tests/prod-check.test.ts` covers it.
