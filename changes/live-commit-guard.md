---
bump: patch
---
Nothing recorded which commit was live, so deploys from parallel sessions silently undid each other. The build now
carries its version and commit, and a local deploy wrapper refuses to replace a live commit it doesn't contain.

- `cloudflare.config.ts`: `BUILD_VERSION` (package.json) and `BUILD_COMMIT` (`git rev-parse HEAD`, `-dirty` with
  local changes, `unknown` without git) as public text bindings in every mode.
- `server/build.ts`, `server/worker.ts`: `/api/health` answers `{ok, version, commit}`, values checked before they
  are echoed; `/api/dev/diagnostics` `worker.version` reads the same binding instead of a stale constant.
- `scripts/deploy.ts` (`bun run deploy:test`, `deploy:prod`, `deploy`): refuses a dirty tree, tags `main-<sha7>` or
  `branch-<sha7>`, refuses when a live version's commit is not an ancestor of HEAD unless `--force`, runs
  `bunx cf deploy` without `--secrets-file`, then waits for `/api/health` to report HEAD. Pure rules in
  `scripts/lib/deploy.ts`, tested in `tests/deploy.test.ts`.
