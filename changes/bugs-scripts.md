---
bump: patch
---
Script fixes from the slop audit: the scripts refuse bad input instead of running on it, and a box run with no start line no longer reruns in Chromium.

- `scripts/lib/box-browser.ts`: `fallsBack` does not rerun a 0 exit with no start line (NO BOX); real failures still fall back.
- `scripts/devtools.ts`: the production guard is `productionRefusal` from `scripts/lib/staging-check.ts`, so every spelling of the production host is refused.
- `scripts/lib/changes.ts`: `2027-02-31` and `2027-13-01` are refused for `--date` and fragment dates through one `realDay` helper.
- `scripts/lib/deploy.ts`: `dirtyFiles` names the new path of a `R  old -> new` rename.
- `scripts/lib/png-io.ts`: a palette index equal to the entry count fails with `bad PNG palette index N`.
- `scripts/lib/staging-check.ts`: `--channel`, `--channel=` and `--chat-channel` with no value are a usage error.
- `scripts/release.ts`: `rollback --percentage` and `deploy --version` are refused.
- `scripts/sprite-score-tap.ts`: the body is built before `writeHead(200)`, so a failed build no longer throws after headers are sent.
- `scripts/agent-rules.ts`: `order-by-tiebreak` also reads a quoted (`"created_at"`) or camelCase (`createdAt`) single sort key.
