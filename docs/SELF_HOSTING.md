# Run your own copy

PixFray is one Cloudflare Worker (Workers Free is enough) and one Twitch app.

## 1. Get the code

Fork the repo and run `bun install`.

## 2. Edit `site.config.js`

| Setting | What to put there |
|---|---|
| `owner` | Your Twitch login and numeric user id. Only this account opens `/admin/dev`. |
| `builtinChannels` | Channels that are always on. Other streamers turn on their own channel on `/start/`. |
| `builtinChannelIds` | Each built-in channel's numeric Twitch user id. Only that account is the channel's broadcaster; a built-in without an id has none. |
| `defaultChannel` | The channel used when a URL names none. |
| `workers`, `origins` | Your Worker names and the https sites they answer on. Durable Object data belongs to the Worker name, so don't rename a Worker that has data. |
| `channelDomains` | A streamer's own domain that opens only their channel. Use `{}` for none. |
| `bot` | The Twitch account of your PixFray chat bot, per site. The PixFray bot is the chat source. Without one, only the site's default channel can connect chat (the way the local tests run); every other channel needs the bot. |

## 3. Register a Twitch app

Follow [TWITCH_SETUP.md](TWITCH_SETUP.md), with `<origin>/auth/callback` as a redirect URL for
every origin and channel domain.

## 4. Store the secrets

Put the deploy secrets in two files outside the repo folder, `~/.pixfray/secrets.json` for production and
`~/.pixfray/secrets.test.json` for the test site:

- `AUTH_SECRET` and `INTERNAL_SECRET`: long random strings, for example `openssl rand -hex 32`.
- `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`.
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

The first deploy of each Worker also creates its D1 database for the daily backups,
`<worker name>-backups`, and the 09:00 UTC cron that fills it. The Free plan allows 10 D1 databases
and 5 cron triggers per account.

It also needs the `REGISTRY` Workers KV namespace, declared as `bindings.kv()` with no id so `cf` can create it on the
first deploy, as it does the D1 database (`cf build` accepts it; check the binding on the test site after deploying). It
holds one copy of the channel list for the `/play/` picker, rewritten only when a channel signs up, pauses or resumes,
so it stays far under the Free plan's 1,000 KV writes and 100,000 reads a day. AuthStore stays the source of truth, and
a local `cf dev` runs without it.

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
