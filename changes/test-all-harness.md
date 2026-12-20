---
bump: patch
---
`bun run test:all` passes on macOS again and leaves no dev server behind.

- `tests/smoke.ts`: the demo overlay at 1920 px and size 64 shows `8/40`, the stage-width cap (1920 / (0.75 × 64)),
  not the link's `cap=50`.
- `tests/e2e-local.ts`: a command's outcome is read from the owner's `/api/admin` (never cached) instead of
  `/api/state`, which the colo keeps 2 s (local `cf dev` too), so a read right after the webhook could be the copy from
  before it and report `no_effect` or a missing `challenge_created`.
- `scripts/test-all.ts`: outside Windows the dev server runs in its own process group and the whole group is ended
  (before, only the shell was, so `cf dev` and its workerd kept port 5199); Ctrl-C and SIGTERM end it too.
