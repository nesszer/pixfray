---
bump: patch
---
`bun run typecheck` now ends with `scripts/agent-rules.ts`, a check of the repo rules that reviews keep catching.

- Hard rules: mod badges only through `MOD_BADGES`, no `src/` imports in `server/`, no site values as literals, no
  wrangler, a second key on time-only `ORDER BY`s, exact dependency versions, `AGENTS.md` within 8,192 bytes, and real
  names in `.coderabbit.yaml`.
- Counted rules, which may fall but not rise (`scripts/agent-rules.baseline.json`): casts with no reason, clock and
  random reads in game rules, and files over 800 lines.
- Nine queries sort rows with the same time by `rowid`, so their order no longer varies.
- `server/discord.ts` and `server/chat-bots.ts` read the site origin and bot login from `site.config.js`;
  `src/served/chat.ts` drops the unused `badges` field; `postQueueTurn` takes `now` from its caller.
