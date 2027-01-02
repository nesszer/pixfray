# PixFray

![A knight types !fight @ninja, the ninja answers !accept, and they duel until the ninja is knocked out](docs/banner.svg)

Pixel fighters for Twitch chat. Every viewer who chats gets a small character on your stream.
Viewers challenge each other in chat, and the duel plays out on the overlay, with Elo ranks, hats
and pets. Viewers can also turn any picture into their own sprite, which a mod approves.

Open source (AGPL-3.0). Runs on one Cloudflare Worker on the free plan.

- Live site: https://pixfray.xyz
- Test site: https://staging.pixfray.xyz

## Add it to your channel

1. Sign in on https://pixfray.xyz/start/ with the Twitch account you stream on.
2. Follow the **Stream setup** checklist it opens. It takes about 10 minutes.

You need OBS (or another app with a browser source). PixFray's own bot, `pixfray`, answers the
chat commands.
You can turn PixFray off at any time; fighters and ranks are kept.

Step-by-step guide: [docs/STREAMER_SETUP.md](docs/STREAMER_SETUP.md).

## Chat commands

| Command | What it does |
|---|---|
| `!fight @viewer` | Challenge someone to a duel |
| `!accept` / `!decline` | Accept or refuse a challenge |
| `!rematch` | Challenge your last opponent again |
| `!ranks` | The top fighters |
| `!daily` | Once per live stream: earn an upgrade point (`!checkin` still works with a rename hint) |
| `!wallet` / `!pay @name 10` | Your PixFray dollars, and sending some |
| `!fray` | A link to make your fighter, or to the one you have |
| `!boss` | Broadcaster or mod, live stream only: bring a chat boss to the stream |
| `!hit` | Join the fight against the chat boss; your fighter keeps attacking (no reply) |
| `!new` | The newest PixFray release and a link to the changelog |

`!changelog` and `!top` still work with a rename hint. `!pet`, `!stats`, `!look` and `!elo` are retired
and answer one notice pointing to your fighter page or `!ranks`; the features stay on the site.

How duels are rolled, dollars and limits: [docs/DUELS.md](docs/DUELS.md).

## Run it locally

```bash
bun install
```

```bash
bun run dev
```

Needs [Bun](https://bun.sh) 1.5.0+ and Node 22.18+ first. See
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Docs

- [Streamer setup](docs/STREAMER_SETUP.md)
- [How duels work](docs/DUELS.md)
- [Pages and overlay options](docs/PAGES.md)
- [Development and tests](docs/DEVELOPMENT.md)
- [Run your own copy](docs/SELF_HOSTING.md)
- [Contribute](CONTRIBUTING.md)
- [All docs](docs/README.md)

## License

Copyright (c) 2026 PixFray contributors. The software is under the [GNU Affero General Public License,
version 3 only](LICENSE): if you change PixFray and let others use your copy, also over a network, you must offer
them your changed source under the same license. Versions up to 0.43.2 were published under the
[MIT license](docs/LICENSE_MIT.txt), which still covers that code.

The character artwork is CC0. See [docs/ASSET_LICENSES.md](docs/ASSET_LICENSES.md). No Twitch or OBS credentials are included.
