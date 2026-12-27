---
bump: patch
---
A folder or link in `changes/` that is named like a fragment no longer stops a staging deploy. Production still refuses it.

- `scripts/deploy.ts`, `scripts/lib/deploy.ts`: `localRefusal` reads `changes/` for a production deploy only.
