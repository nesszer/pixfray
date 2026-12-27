---
bump: patch
---
Token renewal, the developer channel switch and promote no longer misreport or misroute when Twitch or GitHub fails.

- `server/auth.ts`: a Twitch 5xx, a network error or two renewals at once no longer say the broadcaster must reconnect. Only a definite refusal re-reads the stored token, and it asks for a reconnect only when that token is still refused.
- `server/developer.ts`: `?channel=` is lowercased, and an unknown channel is refused with 404 `unknown_channel` before the route runs. Backups, export and restore read `?channel=` themselves and keep their own rules.
- `server/developer.ts`: `promote` refuses an already-merged pull request with no merge commit (409 `merge_commit_missing`), and a deploy that fails after the merge says `merged`.
