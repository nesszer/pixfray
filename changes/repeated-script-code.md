---
bump: patch
---
Three bits of repeated code are gone from the offline scoring scripts, and their results stay the same. The cutout set script now imports the `Credit` type from its shared library instead of repeating it. The rig scorer reuses its existing canvas context for the mask instead of making a second one. The tap scorer keeps the binary mask it already builds and reuses it for the contact sheet instead of cutting the confidence map again.

- `scripts/lib/cutout-score.ts`: exports `Credit`.
- `scripts/cutout-set.ts`: imports `Credit` and drops its local copy.
- `scripts/rig-score.ts`: draws the mask on the existing context.
- `scripts/sprite-score-tap.ts`: stores the cut mask and reuses it in the contact sheet.

Lines: 21 removed, 10 added (git diff --stat over the four scripts).

Risk: low, offline scripts only.

Left as it is, on purpose:

- `scripts/lib/rollout.ts`: the bare rollback command is written out more than once; one helper would add as many lines as it removes, and `tests/rollout.test.ts` pins the printed text.
- `server/channels.ts`: the same comment sits above three casts, because the `casts-need-why` rule asks for a reason at each one.
- `src/intro/chat.ts`: the three short comments give the reason for each `!`; removing them would remove no line.
