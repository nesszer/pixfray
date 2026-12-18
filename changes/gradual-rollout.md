---
bump: patch
---
Gradual production rollout from a local checkout: `node scripts/deploy.ts rollout start` uploads a version and sends
it 10% of traffic, `rollout check` runs the pinned smoke test on both versions and reads the new version's errors,
`rollout step --percent N` raises the share, `rollout promote` moves it to 100% and `rollout rollback` puts 100% back
on the previous version without a build. After a full deploy, `rollout rollback` takes `--version <uuid>` or
`--force`, and a failing `rollout check` prints that command.

- `start` runs the deploy wrapper's checks and refuses pending `changes/` fragments on production, an active split,
  a newest deployment other than the one the guard checked, and a Durable Object or Workflow export change (those
  need the full `node scripts/deploy.ts`).
- `scripts/lib/rollout.ts`: the traffic planners, now shared with `scripts/release.ts`. Raising a share keeps the
  split's version order (past 50% it used to jump to 100%), and a rollback during a split goes back to the version
  that served before it (it used to skip to the one before that).
- `scripts/logs.ts`: `--profile`, `--version <uuid>` and `--errors`.
