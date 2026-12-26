---
bump: patch
---
A rollback now checks that its target version has both Worker secrets before it moves traffic, the same check a deploy makes. A target missing `AUTH_SECRET` or `INTERNAL_SECRET` is refused, the missing names are printed, and traffic stays where it was.

- `scripts/deploy.ts rollout rollback`: refuses a target missing a secret, before the split.
- `scripts/release.ts` (the release job's rollback): reads the target first; if that read fails it warns and rolls back as before.
