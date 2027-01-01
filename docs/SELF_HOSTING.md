# Run your own copy

PixFray is one Cloudflare Worker (Workers Free is enough) and one Twitch app.

## 1. Get the code

Fork the repo and run `bun install`.

## 2. Edit `site.config.js`

| Setting | What to put there |
|---|---|
| `owner` | Your Twitch login and numeric user id, and the contact email shown on `/terms/`. Only this account opens `/admin/dev`. |
| `builtinChannels` | Channels that are always on. Other streamers turn on their own channel on `/start/`. |
| `builtinChannelIds` | Each built-in channel's numeric Twitch user id. Only that account is the channel's broadcaster and can sign up as it; a built-in without an id has none. |
| `defaultChannel` | The channel used when a URL names none. |
| `restoreTestChannel` | Optional: the one channel on your test site that `bun run test:staging` may restore to an earlier time. Don't use your own channel. |
| `workers`, `origins` | Your Worker names and the https sites they answer on. Durable Object data belongs to the Worker name, so don't rename a Worker that has data. |
| `media` | The https origin that holds the home page video (`pixfray-one-pixel-3-web.mp4` and `pixfray-one-pixel-3.mp4`), such as a public R2 bucket on your domain. Put the same origin in the `media-src` of `/` and `/start/*` in `public/_headers`. |
| `source` | Where your copy's source code is public. Every page footer links it. If you change PixFray and let others use it, the [license](../LICENSE) (AGPL-3.0, section 13) says you must offer them your changed source, so point this at your fork. |
| `channelDomains` | A streamer's own domain that opens only their channel. Use `{}` for none. |
| `bot` | The Twitch account of your PixFray chat bot, per site. The PixFray bot is the chat source. Without one, only the site's default channel can connect chat (the way the local tests run); every other channel needs the bot. |

## 3. Register a Twitch app

Follow [TWITCH_SETUP.md](TWITCH_SETUP.md), with `<origin>/auth/callback` as a redirect URL for
every origin and channel domain.

### Kick app (optional)

Kick support is off until you configure it. To turn it on, sign in to Kick with an account that has two-factor
authentication (2FA) enabled, open the [Kick developer settings](https://kick.com/settings/developer), and create an
app. Add the exact redirect URI `<origin>/auth/kick/callback` to the app (Kick matches it exactly; it does not use
prefix matching). Kick has one webhook URL per app: set it to `<origin>/api/kick/webhook` and turn webhooks on. Use a
separate Kick app for staging and production, each with its own redirect URI and webhook URL, because one app cannot
point its webhook at two sites. The same Kick app's client id and secret go in the Worker secrets file for that site.

## 4. Store the secrets

Put the deploy secrets in two files outside the repo folder, `~/.pixfray/secrets.json` for production and
`~/.pixfray/secrets.test.json` for the test site:

- `AUTH_SECRET` and `INTERNAL_SECRET`: long random strings, for example `openssl rand -hex 32`.
- `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`.
- `KICK_CLIENT_ID` and `KICK_CLIENT_SECRET` (optional): the Kick app's client id and secret. Both are needed for Kick
  sign-in, chat and webhooks; leave them out to keep Kick off. Use the staging app's credentials in
  `secrets.test.json` and the production app's in `secrets.json`.
- `ENABLED_PLATFORMS` (optional): set it to `kick` (or a comma list/JSON array such as `kick`) to switch Kick on for
  that Worker. Without it Kick routes answer 404/403 and the pages stay Twitch-only. Put it in the same secrets file
  as the Kick credentials for the site you are enabling.
- `TURNSTILE_SECRET` (optional): the secret key of a Turnstile widget, for the bot check before sign-up (section 5).
- `ERROR_REPORT_DSN` (optional): your Sentry project's DSN, to get server errors there. Without it none are sent.
- `SENTRY_CONFIG` (optional): sentry mode, which counts chatters and pings you on Discord, as JSON text:
  `{"channels":["yourchannel"]}`. Add `"levels"` to change the limits (docs/CONTRACTS.md, Sentry record).
- `DEV_TOOLS_TOKEN`, in the test file only. `cf deploy` uploads every key in the file it's given, so a token in
  the production file would let scripts act as the owner on the live site.

## 5. Deploy

```bash
bunx cf auth login
```

```bash
bunx cf deploy --mode test --secrets-file ~/.pixfray/secrets.test.json
```

Check the test site, then deploy production with the same command without `--mode test`. The hosts
in `origins` and `channelDomains` must be zones on your Cloudflare account.

Once a Worker holds its secrets, later deploys can leave out `--secrets-file`: `bunx cf deploy --mode test` and
`bunx cf deploy` keep the secrets already set. Pass a file again only to add or change a secret.

The first deploy of each Worker also creates its D1 database for the daily backups,
`<worker name>-backups`, and the 09:00 UTC cron that fills it. The Free plan allows 10 D1 databases
and 5 cron triggers per account.

It also needs the `REGISTRY` Workers KV namespace, declared as `bindings.kv()` with no id so `cf` can create it on the
first deploy, as it does the D1 database (`cf build` accepts it; check the binding on the test site after deploying). It
holds one copy of the channel list for the `/play/` picker, rewritten only when a channel signs up, pauses or resumes,
so it stays far under the Free plan's 1,000 KV writes and 100,000 reads a day. AuthStore stays the source of truth, and
a local `cf dev` runs without it.

It also writes room traces to a Workers Analytics Engine dataset, `ANALYTICS`, named `<worker name>_events` (the
Worker name with every character other than a letter, digit or `_` turned into `_`, since the name is a SQL table
name). Nothing needs creating: the dataset appears with its first data point. Analytics Engine has its own Free budget
(100,000 data points written a day, 3 months kept), separate from the 100,000 SQLite rows a day, so with it the busy
trace sources (`alarm`, `duel`, `chat`) keep only 50 rows a day each in the room and every room sends at most 1,000
points a day per busy source. Only those three sources go there, as the source, the message, the channel and four
numbers. Their messages are event types and alarm reasons. Commands, warnings and errors name viewers, and Analytics
Engine can't delete a row, so they stay in the room log and Workers Logs. Read it with the SQL API and an API token that has Account Analytics Read:

```
curl "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $API_TOKEN" \
  -d "SELECT timestamp, blob1 AS source, blob2 AS message, double1 AS lateMs FROM pixfray_events
      WHERE index1 = 'nesszers' AND timestamp > NOW() - INTERVAL '1' DAY ORDER BY timestamp DESC LIMIT 50"
```

Use your own dataset name in place of `pixfray_events`. A local `cf dev` runs without it and keeps 300 rows a day.

The daily backup runs as a Workflow, `<worker name>-backups` (class `BackupWorkflow`, bound as `BACKUP_FLOW`), created
on deploy. The cron starts one instance a day and each channel's backup is its own step, retried on its own. The Free
plan allows 1,024 steps an instance (the run takes one per channel plus three, so 200 channels fit), 10 ms of CPU a
step (a step only asks the room to write its row) and 100 instances running at once per account. Instances are kept 3
days on Free; see them under **Workers & Pages > Workflows** in the dashboard. Without the binding the cron backs up
channel by channel itself.

Profile saves, shop buys, uploads and admin changes are limited to 30 a minute per user by a Workers rate limiter,
`WRITE_LIMIT`. Its `namespace` in `cloudflare.config.ts` is an integer you choose that must be unique on your Cloudflare
account (`7301` production, `7302` test); change it if another Worker on your account already uses those. Its count is
per Cloudflare location and approximate. A local `cf dev` counts in AuthStore instead.

Turnstile (optional) puts Cloudflare's "not a bot" check on /start before **Sign in with Twitch**. In the dashboard,
open **Turnstile > Add widget**, name it, add your site's host names (the production and test hosts from `origins`),
pick **Managed** mode and create it. Put its site key, which is public, in `site.config.js` as
`turnstile: { production: "<site key>", test: "<site key>" }`, and its secret key as `TURNSTILE_SECRET` in the secrets
file of the same environment, then deploy. The check runs only where both are set; leave either out to turn it off.

## 6. Go live

Sign in on `/admin/` as the owner. Send streamers to `/start/`.

The pages, `robots.txt` and `sitemap.xml` need no edits: they take the site's names and domains
from `site.config.js`.

## Limits and security

- Each signed-in user can make 30 changes a minute (more gets 429).
- Durable Objects on Workers Free answer 100,000 requests a day. Sessions and the registry live in the `auth`
  AuthStore object; the write limits and the AI cap are counted on 8 more AuthStore objects (`auth:0` .. `auth:7`), and
  the bot's app token and account are kept in memory per isolate, so a bot reply costs no AuthStore request.
- Dollars show only to mods and the owner, and the public `/health` says only ok.
- Pages send HSTS and a Content-Security-Policy that allows Cloudflare's analytics beacon; the
  overlay's allows only the Twitch chat socket. Adding a script or embed means changing
  `server/security.ts`.
- The owner page's tools are in [DEVTOOLS.md](DEVTOOLS.md) and [LIVE_FIX.md](LIVE_FIX.md). The test
  site's dev token can't deploy to production, save code or start a test deploy.
