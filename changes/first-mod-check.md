---
bump: patch
---
The first moderator check of a channel asks Twitch with two outside calls waited for in sequence, not four, and the bare `/admin/` page makes one AuthStore call, not two or three. The Twitch check, the 60-second verdict and every refusal are the same.

- `server/access.ts`: `access()` and `verdict` moved here from `server/auth.ts`, with two changes. The broadcaster record comes from the bundled read. The write of the verdict starts at the same place and is handed to `waitUntil` when the Worker gives one, so the answer does not wait for it; a failed write is reported like any Worker error, and the person still gets the answer.
- `server/auth.ts`: re-exports `access` from `server/access.ts`, exports `answer`, and drops the unused `parseModerators` import.
- `server/request-auth.ts`: `signedInRecords` reads `broadcaster:<channel>` only when no verdict is kept, the person is not the site owner and the channel is not their own (built-in channels included); `""` is the signed-in account's own channel.
- `server/own-admin.ts`: the bare `/admin/` redirect reads the signed-in account once and passes that read on.
- `server/worker.ts`: the channel route passes its read and the `waitUntil` hand-over to `access()`.

Per first `/api/access` check: 3 AuthStore calls and 4 waits in sequence before, 2 and 2 after. Bare `/admin/`: 2 AuthStore calls before (3 on a cold isolate), 1 after.
