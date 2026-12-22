---
bump: patch
---
`bun run check:box` runs the full check on a cloud box, so several checkouts can check at once without slowing the Mac.

- `scripts/check-box.ts`: runs `bun run check` through `box run`, or on this machine when the check never started on a box.
