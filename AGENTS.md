# PixFray agent guide

PixFray is a Twitch overlay and chat game: chatters walk on stream as pixel fighters and duel through chat
commands answered by the PixFray bot. One Cloudflare Worker (`server/worker.ts`) serves the pages and API, and each
channel is a SQLite Durable Object (`ChannelRoom` in `server/channel.ts`). Pages build with Vite from `src/`.

IMPORTANT: Prefer retrieval-led reasoning over pre-training-led reasoning. Twitch EventSub, the `cf` deploy CLI and
this code change faster than training data. Explore the code first, then read the doc from the index below before
relying on memory. Don't guess commands, flags or paths: they are listed here.

## Commands

| Task | Command |
|---|---|
| Install | `bun install` (Bun 1.5.0 runs scripts, format, lint and types; tests, build and deploy need Node 22.18+) |
| Dev server | `bun run dev`, then http://127.0.0.1:5173 (`.dev.vars`: throwaway values) |
| Before every commit | `bun run check:box` (format, lint, types, unit tests on a cloud box; here if there is none; `bun run check` is always here). Commit hook: gitleaks, `check:fast`; push hook: unit tests |
| Unit tests | `bun run test:unit` |
| Smoke test | `bun run test` (needs dev server) |
| Everything | `bun run test:all` (unit, builds, upload, browser, local e2e) |
| Staging check | `bun run test:staging` (no browser, fake chat only) |
| Production check | `bun run test:prod` (read-only) |
| Deploy to staging | `bun run deploy:test` (guarded, keeps secrets) |
| Deploy to production | `node scripts/deploy.ts rollout start`, then `promote` (DO class change: `deploy:prod`) |
| Version bump | PRs add `changes/<slug>.md`; the release PR runs `bun run release:cut` |

It is not wrangler: never `wrangler deploy` or `--env`.

## Rules

- **Staging first.** Every change deploys to staging (`--mode test`) and is checked there. Production needs the
  owner's explicit go for that specific change; an earlier approval doesn't carry over.
- **Changes land by pull request.** Push a branch, open a PR to `main`; CI and a fresh reviewer agent review it.
  Fix or answer every finding, then squash-merge (docs/DEVELOPMENT.md).
- **Secrets stay out of the repo.** Each Worker already holds its secrets; `cf deploy` without `--secrets-file`
  keeps them. `~/.pixfray/secrets.test.json` holds only `DEV_TOOLS_TOKEN`, read by `scripts/devtools.ts` and
  `bun run test:staging`. Never copy a secret into `.dev.vars`, a test, a doc, a commit or command output.
  `.gitleaks.toml` allowlists only `.dev.vars`.
- **Cloudflare Free only:** SQLite Durable Objects, no paid products.
- **`site.config.js` is the only place** for the owner, built-in channels, domains, Worker names and the bot account.
  Never hard-code a channel, login or domain anywhere else.
- **Never post in Twitch chat as a person's account** (the owner, a broadcaster or an alt), by script, test or
  agent. Staging chat tests use the test site's fake chat (docs/DEVTOOLS.md); real-chat checks are typed by hand.
- **Every behavior change gets a unit test** in `tests/*.test.ts` and a doc update: routes, rules and config in
  `docs/CONTRACTS.md`; anything a streamer sees in `docs/STREAMER_SETUP.md` or `docs/DUELS.md`.
- **Strict TypeScript.** New code is `.ts` with `.ts` imports; `bun run typecheck` fails a TS file outside
  the strict programs. Each `any`, `as` or `!` says why on that line or above (docs/DEVELOPMENT.md).
- **Browser tests run hidden with GPU flags** via `launchChrome()` in `tests/chrome.ts`. `HEADLESS=0` shows them.
- **Design:** read `DESIGN.md` before changing any page or the overlay. It documents the system in
  `public/dashboard.css` (tokens, classes, one gold accent, lock-on selection) and the patterns reviews keep catching.
  Claude Code loads it here: @DESIGN.md

## Where things go

- **Channel setting (on the mod page):** `DEFAULT_CONFIG` in `server/model.ts`,
  `CONFIG_CHECKS` in `server/game.ts`; a `GROUPS` field in `src/admin/rules.ts`; reads in `server/room-*.ts`, `channel.ts`;
  a test with a valid patch and an `invalid_config_<key>` rejection; `docs/CONTRACTS.md` §7.
- **Bot chat command:** `botCommand` or `QUICK_COMMANDS` in `server/room-bot.ts`; command words and reply
  texts in `server/replies.ts` (`BOT_WORDS`, reply builders). Mods' text commands: `server/botcommands.ts`.
- **Who is a mod in chat:** `ev.mod`, set once in `slimEvent` (`server/eventsub.ts`) from `MOD_BADGES`
  (`server/badges.ts`; Sentry reads it too). Don't read badges anywhere else.
  Admin-page access is a separate Helix check in `server/auth.ts`.
- **Refusing the bot as a target:** the single `BOT_TARGET_ACTIONS` check in `server/room-bot.ts`. Keep it one check
  (a future co-op boss).

## Known failure patterns

Each one has happened here. Check for it by name before calling work done.

1. **Lead-mod blind spot:** Twitch gives a lead moderator only the `lead_moderator` badge, not `moderator`.
   Mod checks go through `MOD_BADGES`.
2. **Prod first:** deploying to production before staging, or on a stale approval.
3. **Guessed deploy:** `wrangler`, `--env staging` or a made-up secrets path, not the commands above.
4. **Domain leak:** a production deploy claiming a custom domain that another Worker serves. `channelDomains` stays
   empty unless the owner says otherwise.
5. **Expired session read as a broken deploy:** the `__Host-mini_session` cookie lasts 30 days, so a 401 from
   `/api/admin` after a deploy usually means sign in again.
6. **Duplicate chat line:** Twitch drops a message identical to the same user's previous one within 30 s (a trailing
   space doesn't count). Vary test lines.
7. **Hidden chat tab:** Twitch chat ignores input in a background tab, and Playwright's `connectOverCDP` lands in an
   ad iframe on popout chat. Drive chat with raw CDP plus `Emulation.setFocusEmulationEnabled`.
8. **Winner banner:** the overlay has none; the bot names the winner in chat.

## Docs index

```
[Design]|DESIGN.md: readers, copy, tokens, motion, overlay, primitives, avoid list, verify
[PixFray docs]|root: ./docs
|README.md: map of these docs
|STREAMER_SETUP.md: sign-in, OBS overlay, the bot, mods, viewer sprites, troubleshooting, turning off
|DUELS.md: chat commands, duel rolls, dollars, ranked vs unrated, mod and broadcaster controls
|PAGES.md: every page and overlay URL option (channel size cap arena announce sound bubbles fx demo debug)
|CONTRACTS.md: §1 conventions|§2 routes, registry, admin actions|§3 /api/live|§4 /api/eventsub|§5 characters|§6 game rules|§7 config|§8 modules, signatures|§9 tests, build
|TWITCH_SETUP.md: Twitch app, EventSub chat, PixFray bot account
|SELF_HOSTING.md: site.config.js, Twitch app, secrets, deploy, limits
|DEVELOPMENT.md: local dev, test suites, TypeScript programs, Sentry CLI
|DEVTOOLS.md: test-site tools (bot fighters, scripted duels, fake chat, OBS)
|LIVE_FIX.md: release flow, owner page fix/deploy/rollback, backups
|ASSET_LICENSES.md, CHARACTER_RESERVE.md: character and font sources|PROGRESSION_PLAN.md: historical
[Code]|server/: worker.ts routes|http.ts replies|channel.ts ChannelRoom|room-routes.ts routes, admin|room-bot.ts chat|room-economy.ts shop|room-shared.ts|game.ts rules, config|eventsub.ts webhooks, slimEvent, sendChat|auth.ts sessions, Helix mod checks|channels.ts registry|botcommands.ts|uploads.ts sprites.ts developer.ts security.ts ratelimit.ts setup-steps.ts dedupe.ts tracker.ts points.ts upgrades.ts pets.ts cosmetics.ts
|src/: admin.ts admin/ mod page|dashboard.ts dashboard/ fighter page|start.ts sign-up|setup.ts|intro/ home page 3D|scrub.ts|sprite-maker.ts spritify.ts autosprite.ts|fighter3d.ts voxthumb.ts
|src/served/: overlay.ts entry, overlay-*.ts|pixels.ts canvas|text.ts helpers|arena-client.ts|chat.ts IRC|public/: overlay.html|dashboard.css tokens
|tests/: *.test.ts unit|fakes.ts worker-fakes.ts doubles|smoke.ts|ui.ts arena-browser.ts overlay-gpu-restart.ts|e2e-local.ts|chrome.ts
|scripts/: strict-check.ts|devtools.ts|logs.ts|release.ts|ops.ts|test-all.ts|configure-twitch.ps1
```

## Changing this file

Add a rule when an agent repeats a mistake or a review catches a known gap. Put it in
the narrowest place that enforces it: a test or code check first, this file for judgment. Name new failure
patterns in the list above. Keep this file at most 8,192 bytes (checked by scripts/agent-rules.ts) and the index pointing at real files.
