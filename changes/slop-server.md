---
bump: patch
---
Behind-the-scenes cleanup in the server. Behaviour is unchanged except one extra log line when a Sentry rule check fails.

- `server/`: removes the `SEND_HEADER` alias (senders use `INTERNAL_HEADER`), the `DUELS_PER_DAY` re-export from `chat-budget.ts`,
  the `parseRoomDevLive` and `chatReminderText` aliases, and the unused exports, `boostText` copy in `pets.ts`, and the `now`
  argument of `resetWaitMs`. Other helpers are now module-private (`SITEVERIFY`, `BODY_LIMIT`, `DAILY_ALERTS`, `flushCounts`).
- `server/`: the `lootDue` `now` argument has no default; the `!help` reminder uses `chatHelpText`; `cleanAbility` uses the shared `isAbility` from `parse.ts`.
- `server/`: duplicate integer checks dropped in `points.ts` (`rewardProblem` already checks them) and `room-economy.ts` (`give`); the
  `Couldn't reach Twitch` reply is one constant in `replies.ts`; `parseCfEnvelope` merges its undefined and null branches.
- `server/sentry.ts`: the rule-check ping is no longer wrapped in an empty `try/catch`. A throw now reaches the rules' own catch, which
  logs it; the line is still counted.
- `server/`: `roomExport` counts inline; `game.ts` drops a ternary with equal branches; `auth.ts` drops a repeated `ctx`/`env` assignment.
- `server/`: pets use `slugId` from `uploads.ts` in place of a copy of its slug code; `UploadsContext` is `PetsContext`; `str` lives in `parse.ts` and `fail` in `http.ts`, shared by `points.ts`, `eventsub.ts`, `developer.ts` and `developer-restore.ts`; `developer.ts` parses stored JSON with `parseText` in place of a copy; the upgrade budget loop drops a `break` it can't reach.
- `server/room-shared.ts`: `randomHex` is `hex` from `digest.ts` over 24 random bytes, one copy of the hex code; the digits are unchanged.
- `docs/LIVE_FIX.md` names the header as `INTERNAL_HEADER`; the analytics cap comment says 1,000 a day, matching the constant.
