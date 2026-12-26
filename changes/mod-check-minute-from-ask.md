---
bump: patch
---
A moderator check is now kept for a minute from when Twitch was asked, not from when its answer arrived. A slow answer is kept for less time, and an answer older than a minute is used for that one check and not saved, so a demoted moderator loses the role within a minute of the question.

- `server/access.ts`: `access` reads the time before the Twitch request and saves the verdict until a minute after it.
- `tests/worker-fakes.ts`: `memoryAuth` treats a row past its expiry as missing, like the real AuthStore.
- `tests/mod-check-age.test.ts`: the minute from the question, slow and fast answers, two checks at once, a demotion during a slow check, and a Twitch failure.
- `docs/CONTRACTS.md`: the `server/access.ts` row says where the minute starts.
