---
bump: patch
---
A plain sign-in waits for four outside steps after Twitch sends the person back, not six. The owner lookup is sent with the identity checks, and the sign-out generation is read beside the owner write. The checks run in the same order and refuse the same way.

- `server/auth.ts`: the owner lookup joins the identity and validation calls; `signOutGen` reads `sessgen:<id>` for a plain sign-in and `startSession` takes that read as an optional fourth argument.

Per plain sign-in: waits in a row 6 before, 4 after; Twitch rounds 3 before, 2 after. The number of calls is the same. A refused identity now also costs one owner lookup.
