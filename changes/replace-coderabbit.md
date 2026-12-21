---
bump: patch
---
The nesszer org's CodeRabbit subscription is cancelled, so a fresh reviewer agent (one that didn't write the change)
now reviews each pull request alongside CI. Findings still get fixed or answered before squash-merge.

- `AGENTS.md`, `docs/DEVELOPMENT.md`: the PR review step names the reviewer agent instead of CodeRabbit.
- `.coderabbit.yaml`: kept, marked unused.
