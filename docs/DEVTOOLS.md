# Test-site devtools

`scripts/devtools.ts` drives the **test site** (staging.pixfray.xyz) from a terminal: bot fighters,
scripted duels, and an alt account that types in real Twitch chat. Production has none of this.

## How it is locked down

- `DEV_TOOLS_TOKEN` is a Worker secret declared only by `cf deploy --mode test`
  (`cloudflare.config.ts`). The production Worker has no such binding, so no token can match there.
  `tests/worker.test.ts` checks both configs and the token gates below; `tests/dev-api.test.ts` covers `/api/dev/*`.
- A request with `Authorization: Bearer <token>` acts as the owner for `/api/dev/*` and
  `/api/admin/*`, and is the only way into `/api/devtools/<channel>/(profile|chat|live|shop|style|export)`. A wrong or short
  token gets 401; an owner session without the token gets 404 from `/api/devtools`.
- On `/api/dev/*` and `/api/admin/*` the token may do only what the scripts that send it use (server/developer.ts
  `DEV_TOKEN_ALLOWED`); everything else gets 403 `dev_token_not_allowed`, before any room or GitHub call:

  | Request | Used by |
  | --- | --- |
  | `GET /api/admin/<channel>` | scripts/ops.ts `stage-chat` (waits for the test bot's chat) |
  | `POST /api/admin/<channel>` `removePlayer` | scripts/devtools.ts `clean` |
  | `POST /api/admin/<channel>` `giftDollars` | scripts/devtools.ts `gift` |
  | `POST /api/dev/settings` `connectChat` | scripts/ops.ts `stage-chat` (the test bot takes the chat over) |
  | `POST /api/dev/rollback` `target:"test"` | tests/dev-api.test.ts |

  Repo reads (`code/tree`, `code/file`), `code/pr`, `restore`, `diagnostics`, config changes and every other admin
  action need the owner signed in with Twitch. `scripts/ops.ts postdeploy` uses the owner's browser session, not the
  token. To let a new script use another op, add it to the list with the script that needs it.
- The token can't change production or the code: promote, hotfix and rollback to production, `code/save` and the
  test `deploy` return 403 `owner_session_required`; only the owner signed in with Twitch in the last 10 minutes can
  run them (an older session gets 403 `fresh_login_required`; other `/api/dev` routes, the ones scripts/ops.ts calls,
  take any owner session). The owner's
  session can't save build files either (`package.json`, `package-lock.json`, `bun.lock`, `bunfig.toml`, `.npmrc`, `site.config.js`,
  `site.config.ts`, `cloudflare.config.ts`, `vite.config.{js,mjs,cjs,ts,mts,cts}`,
  `postcss.config.{js,mjs,cjs,ts,mts,cts}`, `.postcssrc`, `.postcssrc.{json,yaml,yml,js,cjs,mjs,ts,cts,mts}`,
  `wrangler.{json,jsonc,toml}`, `tsconfig.json`, `tsconfig.<name>.json`, `types/`, `scripts/`): `code/save`
  returns 403 `build_file`, reading them still works.
- The token lives in `~/.pixfray/secrets.test.json` (outside the repo) next to the Twitch app credentials, so the
  normal test deploy uploads it:
  `bunx cf deploy --mode test --secrets-file ~/.pixfray/secrets.test.json`. `cf deploy` uploads every key in the secrets file, so the production file
  (`~/.pixfray/secrets.json`) must not hold it.
- Chat posts go out only after Twitch confirms the channel is offline. If that check fails, nothing is
  sent.

## Bots

Bots are profiles with ids `testbot:a` … `testbot:d` (logins `testbot_a` …). They can't collide with
real Twitch ids, which are numeric.

```bash
node scripts/devtools.ts seed --bots 2
node scripts/devtools.ts duel a b
node scripts/devtools.ts state
node scripts/devtools.ts live on
node scripts/devtools.ts say a "!checkin"
node scripts/devtools.ts say a "!wallet"
node scripts/devtools.ts say a "!pay @testbot_b 10"
node scripts/devtools.ts gift a 300
node scripts/devtools.ts style a 200
node scripts/devtools.ts buy a pet fox
node scripts/devtools.ts equip a fox
node scripts/devtools.ts say a "!pet"
node scripts/devtools.ts clean
```

- Chat lines always go through the test site's chat route, the way a Twitch chat message arrives.
  `duel`, `say` and `real-duel` take no `--via` flag.
- `clean` removes the bots from the arena and deletes their profiles and ranks.
- `live on` makes `!checkin` see a live stream with a new stream id, so each `live on` is the next
  stream for streaks (`--stream <id>` reuses one). `!pay` needs it too. `live off` answers "not live", and `live real`
  goes back to asking Twitch. Only the test Worker reads this, because only it has the token.
- `buy <bot> <pet|hat|recolor|petcolor|accessory|trail|effect|taunt|title> <id>` (or `buy <bot> slot`)
  spends the bot's dollars like the viewer page's Buy button (`gift` them first, or `style` for anything but a pet).
  `style <bot> <amount>` adds style dollars the way a channel point reward does. `equip <bot> <pet|none|->`
  brings a pet the bot owns (`-` keeps the current one) and takes `field=id` pairs for cosmetics it owns
  (`recolor`, `petColor`, `accessory`, `trail`, `winEffect`, `taunt`, `title`, `build`). It keeps the
  character, color and hat.

## Alt account in real chat

Use a second Twitch account, never the main one. It signs in once with a device code (scope
`user:write:chat` only), using the test Twitch app. Tokens are saved in `~/.pixfray/devtools.json`
(outside the repo) and refreshed automatically.

```bash
node scripts/devtools.ts login
node scripts/devtools.ts alt-profile
node scripts/devtools.ts real-duel --bot a
```

- `login`: open the printed twitch.tv/activate link signed in as the alt, then enter the code.
- `alt-profile`: gives the alt a saved fighter on the test site.
- `real-duel`: the alt sends `!fight @<bot>` in real Twitch chat. Twitch chat posts only while the
  channel is offline. The script waits until the challenge reaches the test site, then the bot answers
  `!accept` through the chat route. Bots cannot type in Twitch chat, so their answers go through the
  test site route.

The test channel needs the PixFray bot turned on, and the alt signed in with `login`. If the challenge
doesn't arrive within 20 seconds, the script stops and says so.

`chat <message>` sends any single line as the alt.

## Owner checks on the deployed sites

`scripts/ops.ts` uses a Chrome profile signed in to Twitch as the broadcaster and to the site as the owner
(`PIXFRAY_CHROME_PROFILE`, the Chrome user data folder) and the test secrets (`MINI_SECRETS`, default
`~/.pixfray/secrets.test.json`). It prints no secret.

```sh
node scripts/ops.ts postdeploy           # after a production deploy: chat and loot status of every channel that is on
node scripts/ops.ts postdeploy --test    # the same for the test site
node scripts/ops.ts stage-chat --live "!fray" "!checkin" "!wallet"
```

`postdeploy` fails when a built-in or loot channel's chat isn't connected. `stage-chat` refuses while the default
channel is live. It lets the test site's bot take that channel's chat, types each line in the real popout chat
(after a throwaway line: the first one typed after the popout loads never arrives) and prints the bot's answers.
Then, even after a failure, it ends the pretend stream (`--live`), hands the chat back to the production bot and
types `!elo`, and fails unless production heard it (`botStatus.heardAt` moves even while the bot is off).

## OBS

`work/obs-devtools-run.mjs` (local, outside the repo) refreshes the test-site browser source, runs a
bot duel and saves OBS frames. It refuses to start while OBS is streaming or recording.
