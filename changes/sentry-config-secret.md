---
bump: patch
---
The repository is public, so sentry mode's channel list and limits, and the error tracker's address, are now Worker
secrets instead of code. Set both secrets on a Worker before deploying this version to it: without them sentry mode
records nothing and no error reports are sent.

- `SENTRY_CONFIG` replaces `site.config.js` `sentry`: `{"channels":[...],"levels":{...}}`. `levels` can change any
  number in `SENTRY_LEVELS` (`server/sentry-rules.ts`), which stays as the default; a mistake in it keeps the defaults.
- `GET /api/sentry/:channel` answers `customLevels`, true while the secret's limits are in use.
- `ERROR_REPORT_DSN` replaces `site.config.js` `errors`, so a copy of the site no longer reports to our project.
- The Discord level texts no longer name account ages, since the limits can change.
- `.gitignore`: `.decisions.json` and `semantic-review/`, local notes.
