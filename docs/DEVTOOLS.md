# Test-site devtools

`scripts/devtools.ts` drives the **test site** (staging.pixfray.xyz) from a terminal: bot fighters
and scripted duels through the test site's fake chat. Production has none of this.

**Rule: nothing posts in Twitch chat as a person's account.** Staging chat tests use fake chat (`devtools.ts say`,
below); a check that needs real Twitch chat is typed by hand.

## How it is locked down

- `DEV_TOOLS_TOKEN` is a Worker secret declared only by `cf deploy --mode test`
  (`cloudflare.config.ts`). The production Worker has no such binding, so no token can match there.
  `tests/worker.test.ts` checks both configs and the token gates below; `tests/dev-api.test.ts` covers `/api/dev/*`.
- A request with `Authorization: Bearer <token>` acts as the owner for `/api/dev/*` and
  `/api/admin/*`, and is the only way into `/api/devtools/<channel>/(profile|chat|live|welcome|shop|style|sprite|export)`. A wrong or short
  token gets 401; an owner session without the token gets 404 from `/api/devtools`.
- One more route takes the token as the owner because something uses it that way (server/worker.ts
  `DEV_OWNER_PATHS`): `/api/assets/<channel>`, where tests/upload-workerd.ts uploads 25 characters in bulk, past the
  write limit, and deletes one. Its reads answer as they would for the owner; its writes are limited to `POST` and
  `DELETE` (`DEV_TOKEN_ALLOWED`), and any other method gets 403 `dev_token_not_allowed`. On every other route the
  token signs nobody in: the owner's sentry view (`/api/sentry`), viewer sprite uploads (`/api/sprite`), sprite review
  and approval (`/api/sprites`), `/api/profile` and `/api/shop` answer it 401, and `/api/session` shows no user. Bots get their
  profiles through `/api/devtools/<channel>/profile` instead, and their viewer sprites through
  `/api/devtools/<channel>/sprite` (Viewer sprites for bots, below).
- On `/api/dev/*` and `/api/admin/*` the token may do only what the scripts that send it use (server/developer.ts
  `DEV_TOKEN_ALLOWED`); everything else gets 403 `dev_token_not_allowed`, before any room or GitHub call:

  | Request | Used by |
  | --- | --- |
  | `GET /api/admin/<channel>` | the owner's local status checks (read only) |
  | `POST /api/admin/<channel>` `removePlayer` | scripts/devtools.ts `clean` |
  | `POST /api/admin/<channel>` `giftDollars` | scripts/devtools.ts `gift` |
  | `POST /api/dev/rollback` `target:"test"` | tests/dev-api.test.ts |
  | `POST /api/dev/restore` with `channel` exactly `site.config.js` `restoreTestChannel` | tests/staging-check.ts |
  | `POST /api/assets/<channel>` | tests/upload-workerd.ts (bulk uploads) |
  | `DELETE /api/assets/<channel>/<id>` | tests/upload-workerd.ts (frees a slot) |

  Repo reads (`code/tree`, `code/file`), `code/pr`, a `restore` of any other channel, `diagnostics`, config changes and every other admin
  action need the owner signed in with Twitch. `scripts/ops.ts postdeploy` uses the owner's browser session, not the
  token. To let a new script use another op, add it to the list with the script that needs it.
- The token can't change production or the code: promote, hotfix and rollback to production, `code/save` and the
  test `deploy` return 403 `owner_session_required`; only the owner, after **Sign in again**
  (`/auth/login?fresh=1`) in the last 10 minutes, can run them (an older session gets 403 `fresh_login_required`; other `/api/dev` routes, the ones scripts/ops.ts calls,
  take any owner session, except a restore's POST, which needs the recent sign-in too). The owner's
  session can't save build files either (`package.json`, `package-lock.json`, `bun.lock`, `bunfig.toml`, `.npmrc`, `site.config.js`,
  `site.config.ts`, `cloudflare.config.ts`, `vite.config.{js,mjs,cjs,ts,mts,cts}`,
  `postcss.config.{js,mjs,cjs,ts,mts,cts}`, `.postcssrc`, `.postcssrc.{json,yaml,yml,js,cjs,mjs,ts,cts,mts}`,
  `wrangler.{json,jsonc,toml}`, `tsconfig.json`, `tsconfig.<name>.json`, `types/`, `scripts/`): `code/save`
  returns 403 `build_file`, reading them still works.
- The test Worker already holds the token as a secret, and a deploy without `--secrets-file`
  (`bunx cf deploy --mode test`) keeps it. `~/.pixfray/secrets.test.json` (outside the repo) holds only
  `DEV_TOOLS_TOKEN`, which `scripts/devtools.ts` and `bun run test:staging` read. A deploy given a secrets file uploads
  every key in it, so never pass the token in a production deploy.
- Fake chat lines never reach Twitch: the reply comes back in the JSON, and the room posts nothing on its own for them
  (see Fake chat below).

## Bots

Bots are profiles with ids `testbot:a` … `testbot:d` (logins `testbot_a` …). They can't collide with
real Twitch ids, which are numeric.

```bash
node scripts/devtools.ts seed --bots 2
node scripts/devtools.ts duel a b
node scripts/devtools.ts state
node scripts/devtools.ts live on
node scripts/devtools.ts say a "!daily"
node scripts/devtools.ts say a "!wallet"
node scripts/devtools.ts say a "!pay @testbot_b 10"
node scripts/devtools.ts gift a 300
node scripts/devtools.ts style a 200
node scripts/devtools.ts buy a pet fox
node scripts/devtools.ts buy a petslot
node scripts/devtools.ts equip a fox
node scripts/devtools.ts say a "!ranks"
node scripts/devtools.ts say c "!drop" --mod
node scripts/devtools.ts say a "!loot"
node scripts/devtools.ts sprite a knight.png Knight
node scripts/devtools.ts sprite a remove
node scripts/devtools.ts clean
```

- `welcome` (`POST /api/devtools/<channel>/welcome`, which the room answers at `/dev-welcome`) makes the next overlay that opens play the welcome fight again. It is test-site only: production has no token, so the route answers 404.
- Chat lines always go through the test site's fake chat route (`POST /api/devtools/<channel>/chat`). `duel` and
  `say` take no `--via` flag. `say` prints the bot's reply lines.
- `--mod` (last on the line) gives the line a mod badge, for `!boss`, `!drop`, `!fray on|off|debug`, `!resetpair` and `!charac`.
- `clean` removes the bots' viewer sprites, then the bots from the arena, and deletes their profiles and ranks.
- `live on` makes `!daily` see a live stream with a new stream id, so each `live on` is the next
  stream for streaks (`--stream <id>` reuses one). `!pay` needs it too. `live off` answers "not live", and `live real`
  goes back to asking Twitch. Only the test Worker reads this, because only it has the token.
- `buy <bot> <pet|hat|recolor|petcolor|accessory|trail|effect|taunt|title> <id>` (or `buy <bot> slot`, or `buy <bot> petslot`, which takes no id and buys the bot's next pet slot)
  spends the bot's dollars like the viewer page's Buy button (`gift` them first, or `style` for anything but a pet or a pet slot; pets and pet slots take duel dollars only).
  `style <bot> <amount>` adds style dollars the way a channel point reward does. `equip <bot> <pet|none|->`
  brings a pet the bot owns (`-` keeps the current ones). Give up to three pets in order to bring several at once, the first one leading; `none` takes them all out and takes `field=id` pairs for cosmetics it owns
  (`recolor`, `petColor`, `accessory`, `trail`, `winEffect`, `taunt`, `title`, `build`). It keeps the
  character, color and hat. `petSpots=<spot,spot,...>` sets where each brought pet stands, comma-separated in
  place order (lead, 2nd, 3rd), e.g. `petSpots=behind,above`; each spot is one of `behind`, `front`, `shoulder`,
  `head`, `above`, `far`, and no spot may repeat. Leaving `petSpots` out keeps the bot's saved ones.
- `/api/devtools/<channel>/profile` takes `morePets`, a list of up to two more pet ids in order after `pet`. It
  makes the same checks as a viewer save: each pet must be owned and exist, no pet may repeat, and the bot needs
  the slot. Leaving `morePets` out keeps the bot's saved ones. It also takes `petSpots`, a list of at most three
  spot ids in place order (lead, 2nd, 3rd) from `behind|front|shoulder|head|above|far`, beside `pet` and
  `morePets`; an unknown id or the same spot twice is refused, and leaving `petSpots` out keeps the bot's saved
  ones.

## Viewer sprites for bots

`sprite <bot> <file.png> [label]` gives a bot a real approved viewer sprite, so visual tests cover the viewer sprite
path (catalog entry with `owner`, the public PNG at `/api/assets/<channel>/<id>`, the fighter wearing it) without a
viewer upload or a mod approval, which the token can't do. It calls `POST /api/devtools/<channel>/sprite` with
`{login, label, image}`:

- Only `testbot_a` … `testbot_d` may own one (ids `testbot:a` …); any other login gets 400 `not_a_bot`, in the
  Worker and again in the room. A real viewer never owns a seeded sprite.
- The image gets the same checks as a viewer's send (`validateSprite`, `SPRITE_LIMITS`): a PNG at most 128 by 128 px
  and 64 KB, a label of 1-24 characters. It is stored as a waiting row and approved by `reviewSprite`, the same step as
  a mod's approval (`reviewed_by` is `devtools`), so it replaces the bot's earlier sprite and a bot with a saved
  fighter wears it at once. The daily send limit and the 40-waiting cap don't apply; the 300-approved cap does: when other owners
  already hold 300 approved sprites, the seed gets 409 `live_limit` and nothing is stored (a bot replacing its own
  sprite is not blocked).
- `sprite <bot> remove` (`DELETE /api/devtools/<channel>/sprite` with `{login}`) removes every sprite the bot owns,
  as a mod's remove does: fighters wearing it go back to the default character. `clean` runs it for every bot. Its
  body holds only `{login}`; one over 1 KB gets 413 `body_too_large`.
- The room route behind it (`/dev-sprite`) exists only on a Worker with `DEV_TOOLS_TOKEN`, so production has neither
  half.

## Fake chat

The room reads a fake line as the PixFray bot reads chat, so every chat command answers: duels, `!wallet`,
`!give`, `!daily`, `!new`, `!ranks`, `!fray` (and `on`, `off`, `debug`), `!loot` (and its typos), `!drop`,
`!boss`, `!hit`, `!resetpair`, `!charac`, the legacy hints (`!checkin`, `!changelog`, `!top`), the retired notices
(`!pet`, `!stats`, `!look`, `!elo`) and the channel's custom commands. Each line runs once, through one path.
A mod's `!boss` answers with the open line instead of posting it, and `!hit` counts with no reply.

- A room with no chat subscription gets a local one (`local-dev-…`) on its first fake line. The room never treats
  a `local-` subscription as Twitch, so it posts no results, expired challenges, reminders or automatic drops.
- A `!drop` from fake chat answers with the drop's open line instead of posting it, and the drop's summary goes to
  the room log (`fake chat loot summary (not posted)`) instead of chat. A fake line never changes the bot account
  the room saved from real chat.
- A room on a real Twitch chat subscription (connected, or still waiting for Twitch to confirm it) refuses fake lines
  with 409 `real_chat_connected` and changes nothing: its alarm would post the results and expired challenges of
  fake duels as the bot in real chat. Use a channel whose chat is off (`--channel`), or disconnect chat on the admin
  page first. A revoked or missing subscription is cleared, so that room takes fake lines on a local one. When real
  chat is connected again after fake lines, the bot skips the result of every duel that ended before the connect,
  even one the stream hasn't revealed yet, while a real duel played after it is announced. Fake challenges still
  open are cancelled, so none expires into real chat.
- Lines read as the bot reads them (`!fray`, `!loot`, `!drop`, custom commands …) count toward the room's cap of
  14 command replies per 30 s; a line over it answers `reply_limit`.

## No-browser staging check

```sh
bun run test:staging                          # sections 1-2 on the default channel, fake chat on a picked one
bun run test:staging -- --chat-channel <c>    # fake chat on this channel (refused if its chat is real)
bun run test:staging -- --no-chat             # pages, API and live socket only, no token needed
bun run test:staging -- --no-restore          # leave out the restore check
bun run test:staging -- --wait 120       # wait for this checkout's build to answer, then run the checks (--expect-commit <sha> to pick the commit)
bun run test:staging:overlay                  # one headless look at the deployed demo overlay
```

The read-only checks run together and print in a fixed order. The edge limit is kept by pacing: at most 18 counted requests per 10.5 s. Leave ten seconds between two runs, or the edge limit can refuse the live socket (`socket closed 1006`).

- It talks to `MINI_BASE_URL`, else the test origin in `site.config.js`, and refuses production. It prints one
  PASS, FAIL or SKIP line per check and exits 1 on any FAIL.
- Reads only, with fetch: health, channels, pages and their `public/_headers` headers, edge cache hits, and the live
  socket (snapshot, `ping`/`pong`).
- Fake chat needs the token (`DEV_TOOLS_TOKEN`, else `MINI_SECRETS` or `~/.pixfray/secrets.test.json`), which it
  never prints and redacts from errors; without it that section is SKIP. It never posts in Twitch chat: lines go
  to `/api/devtools/<channel>/chat` only. It picks `--chat-channel`, else the first channel in `/api/channels` whose
  public chat is the local fake one, or off and not pending (no bot, not connected to Twitch). A 409
  `real_chat_connected` stops the section as FAIL-SAFE, and it doesn't try another channel. It seeds `testbot_a`
  and `testbot_b`, plays `!fight` / `!accept` to a finished duel, asks `!wallet`, checks the live socket got
  coalesced snapshots, then removes both bots (`removePlayer`). A request that hits the zone's edge rate limit
  (HTML 403/429, docs/CONTRACTS.md §2) waits its `Retry-After` and retries, up to twice.
- The restore check runs on `restoreTestChannel` only. It adds `testbot_a` and a test character, restores the
  channel to an hour ago, where neither can be, and then undoes the restore. It fails unless both are gone after the
  restore and the leaderboard and character list are exactly as before after the undo (`lastSeen` aside).
- If the room refuses mid-seed, the cleanup still removes every test bot whose profile was saved.
- The overlay check opens `/overlay.html?demo=1` (fake chatters, no Twitch connection) in headless Chrome and blocks
  every request and WebSocket to Twitch (the IRC socket included), failing if the page tries one.

## Owner checks on the deployed sites

`scripts/ops.ts` uses a Chrome profile signed in to Twitch as the broadcaster and to the site as the owner
(`PIXFRAY_CHROME_PROFILE`, the Chrome user data folder). It only reads, never types in chat, and prints no secret.

```sh
node scripts/ops.ts postdeploy           # after a production deploy: chat and loot status of every channel that is on
node scripts/ops.ts postdeploy --test    # the same for the test site
```

`postdeploy` fails when a built-in or loot channel's chat isn't connected.

## OBS

`work/obs-devtools-run.mjs` (local, outside the repo) refreshes the test-site browser source, runs a
bot duel and saves OBS frames. It refuses to start while OBS is streaming or recording.
