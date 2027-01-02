# Changelog

Code, tooling and operations changes, newest first. What players and streamers notice is on the site's `/changelog/`
page (`changelog/index.html`). Both use the version in `package.json`.

Rules (checked by `tests/changelog.test.ts`):

- The newest version here equals `package.json` `version`, which is what production runs.
- Every release on `/changelog/` has a heading here with the same date. A release with nothing a player or streamer
  would notice appears only here.
- Versions are semver below 1.0: a minor bump for new things players or streamers can see, a patch bump for fixes
  and behind-the-scenes work.
  0.1.0 to 0.7.1 were cut after the fact from git history.
- A pull request doesn't edit this file's headings: it adds a fragment in `changes/` (`changes/README.md`), and
  every fragment there must parse. `bun run release:cut` writes the next heading from the fragments at release time
  (docs/LIVE_FIX.md "Versions").

## 0.49.1 - 2027-01-02

Chat boss text on the overlay fits smaller OBS Browser Sources and keeps every line on screen.

- `src/served/overlay-boss-paint.ts`: the boss sign, damage numbers, off-stage hit rows and win or escape banners reflow on short or narrow stages, and the ending lines draw outside the knockout push-in zoom.
- `src/served/overlay-boss-name.ts`: the big entrance name shrinks to fit short stages.
- `src/served/overlay-fx.ts`: knock-out text stacks clear of the boss sign and fighter names; any that don't fit stay hidden.

## 0.49.0 - 2027-01-02

Viewers' chat messages no longer show above their fighters unless the streamer turns them on.

- `overlayChatText` channel setting (default false), its own overlay switch in `src/served/switches.ts`. It is a new
  key, so channels saved before it start off and no stored setting is rewritten; a rollback brings the old behavior back.
- `overlayBubbles` keeps its saved value and now covers win taunts alone. `bubbles=0` in a link still hides both, and
  `chat=1` shows chat messages from the link.
- A chat line no longer takes down the chatter's win taunt while chat messages are off.

## 0.48.2 - 2027-01-02

The chat boss also runs on miolafff in production.

- `site.config.js`: `miolafff` joins `nesszerra` in the production boss list. Bosses come by themselves there too, unless the Rules tab's switch is off.

## 0.48.1 - 2027-01-02

The fighter page's character grid builds only the tiles it shows (12 plus the picked one while collapsed) and builds the rest in short slices on "Show all", a group change or the first search, so a channel with hundreds of characters loads and filters faster.

- `src/dashboard/fighter.ts`: lazy sliced grid building, keeping catalog order, search over all names and the picked tile present.
- `src/dashboard/char-grid.ts`: pure group, match and first-tile rules.

The fighter page starts loading a signed-in viewer's profile and access check as soon as the session answers,
beside the channel reads, and Save no longer waits for the access check. When the channel catalog lists the
same characters as the early static list, the grid is not built a second time.

- `src/dashboard.ts`: start profile and access from the session answer, apply the admin link when access arrives, and skip a duplicate grid render.
- `src/dashboard/load.ts`: the load helpers.

The 3D fighter stage keeps built cube bodies and pets when only another part of the look changes, and keeps up to four retired parts to bring back, cutting hover and look-switch work.

- `src/ui.ts`, `src/look-key.ts`: name the body and each pet slot separately, including uploaded picture URLs and readiness.
- `src/fighter3d.ts`, `src/part-cache.ts`: reuse unchanged parts, revive retired ones during or after their leave animation, restart the gather-in, and cap retired parts at four.

The mod page skips redrawing the Players and Rules tables while those tabs are hidden, then draws them when the tab opens.

- `src/admin/state.ts`: one `tabShown` check for hidden tabs; `selectTab` draws the waiting tables once the tab shows.
- `src/admin/arena.ts`: Players rows, Ranks and the Crown race wait for their tab.
- `src/admin/rules.ts`: Version history waits for the Rules tab.

The arena overlay starts its catalog fetch alongside the channel state read and skips the bundled characters file it
already contains.

- `src/served/overlay.ts`: the arena catalog read starts with `readChannel()`; off channels still show their off
  screen at once, and other link modes keep their old order.
- `src/served/overlay-sprites.ts`: `addCatalog` and `loadArenaCatalog` report whether entries arrived, so a failed or
  empty catalog falls back to `assets/characters.json`.

The `/play/` channel picker no longer downloads every built-in character's animation frames.

- `server/catalog.ts`: `/api/picker` sends built-in characters as `{id, url}`; a channel's own uploaded looks stay whole.
- `src/dashboard/thumb.ts`: a built-in tile whose ready picture fails reads the full character list, then draws live.

The 3D arena on `/` sends less cube data to the graphics card each frame.

- `src/intro/voxels.ts`: a fighter uploads only the span of cubes whose matrices changed, and nothing when none did.
- `src/start-props.ts`: loose cubes upload only the span that moved, and nothing while none are in the air.

The home page draws its first 3D scene sooner on slow connections and slower phones.

- `src/start-scene.ts`, `src/start-cast-build.ts`, `src/start-cast-loader.ts`: loads and builds only the first scene's two hosts before the first drawing, then loads the rest and builds one fighter per idle slice, finishing the cast near the scroll first; a scene waits until its cast is ready. Each picture is requested once. Reduced motion loads and builds the whole cast before its one still; onboarding skips guests and raiders, which it never shows.
- `src/start-pace.ts`: waits for the graphics card without freezing the page before the canvas gets its size; the hosts are built before the card gets any work.
- `start/index.html`, `src/intro/back.ts`: the video poster loads only when the video is within about a screen, with a `<noscript>` video carrying the poster when JavaScript is off.
- `src/dom.ts`: `h` and `$` moved out of `src/ui.ts` (re-exported there) so the start page no longer loads the hats, pets and cosmetics scripts.

## 0.48.0 - 2027-01-02

A chat boss also comes by itself: every 45 to 60 minutes while the channel is live and at least 3 people are watching.

- `server/boss.ts`, `server/room-boss.ts`, `server/channel.ts`, `server/room-parking.ts`: a boss timer (`boss_fight.auto_at`, alarm reason `boss_auto`) beside the loot timer. It never opens during a loot drop or another boss, shares the 5-a-day limit with `!boss`, starts over after any boss, and is parked while the channel is offline.
- `server/eventsub.ts`, `server/chat-adapter.ts`: the live check also returns Twitch's viewer count.
- `src/admin/rules.ts`: the "Bosses come by themselves" switch (`bossAuto`, on by default) in the Chat boss group.
- `server/config-roles.ts`: only the broadcaster or the owner can change the two boss payouts, like the other payouts; a moderator could before.

The chat boss hits back, and one `!hit` keeps a fighter attacking until the fight ends.

- `server/boss.ts`, `server/room-boss.ts`, `server/channel.ts`: a combat round every 4 seconds from the room's alarm. Every standing fighter attacks, then the boss knocks out a quarter of them every 2nd round, every round under 30% health. Each fighter's totals live in one `boss_fight` row, so a round costs one row write. Boss health is now 220 for each of the last fight's hitters, scaled to the fight's length.
- `src/served/overlay-boss-strike.ts`: fighters run up and swing, and each boss winds up and strikes with its own attack animation, knockouts and a red rage look.
- `src/served/boss-sound-styles.ts`, `src/admin/rules.ts`: the Boss sounds pick on the Rules tab (`bossSounds`: classic, deep, arcade, soft, off), and `bosssounds=` in the overlay link.

Three fixes to the chat boss, found in review before it shipped.

- `server/room-boss.ts`: no boss comes, by itself or with `!boss`, while duels are paused; nobody could have joined it.
- `src/served/overlay-fx.ts`: the "Off" boss sounds also silence the hit, knockout, miss, chime and coin sounds the boss fight plays.
- `src/served/overlay-boss.ts`: in a round with more than 12 attackers, the rest also swing and land at their own time.

116 more built-in fighters and 12 new chat bosses: the Kenney reserve, Scribble shapes and Extended Enemies, the rest of the LootStrike characters, enemies and bosses, the remaining Sengoku heroes, soldiers, yokai and variants, and the Xianxia heroes, monsters, variants and bosses.

- `scripts/build-characters.ts`: new Kenney packs, LootStrike enemy and boss packs, and 128 character entries.
- `boss: true` in `characters.json` (`bossOnly` in `scripts/build-characters.ts`) marks the 12 boss-only characters: `server/boss.ts` adds them to the chat boss, and the picker, the overlay's random fighters `!avatar` and fighter saves leave them out.
- `src/character-groups.ts`: group assignments for every new fighter.
- `src/served/lookalikes.ts`: look-alike families for recolours and variants.
- `docs/ASSET_LICENSES.md` and `docs/CHARACTER_RESERVE.md`: licenses and reserve status.
- `wyMob` and `wyBoss` now mirror every Sengoku and Xianxia monster; 8 live ones (Spear Ashigaru, Warrior Monk, Fox Demon, Shadow Wolf, Pale Ghost, Thunder Bird, River Snake, Toad Spirit) faced away from their opponent.

25 more cosmetics: 5 recolors (also pet colors), 6 accessories, 4 trails, 4 win effects, 3 taunts and 3 titles, all code-drawn originals.

- `server/cosmetics.ts`: new ids, labels and shop prices by kind.
- `src/served/cosmetics-accessories.ts`, `cosmetics-trails.ts`, `cosmetics-effects.ts`: drawing code, split out of `src/served/cosmetics.ts`.
- `src/served/overlay-draw.ts`: the face mask hides on drawn knockout frames like the other face wear.

33 more hats (41 total), drawn in code like the first 8. They unlock from 0 to 19 wins, and the crown stays the last.

- `server/upgrades.ts`: new hat ids, labels and wins, in unlock order.
- `src/served/hats.ts`: a pixel grid for each new hat.
- `tests/hat-art.test.ts`: the list and the drawings must match, and no two hats share a shape.

14 more built-in pets (28 total) across all five tiers, drawn in code like the first 14.

- `server/pets.ts`: new pet ids, labels, tiers and stat boosts.
- `src/served/pets.ts`: pixel grids for Snail, Bee, Crab, Raccoon, Hedgehog, Penguin, Koala, Panda, Octopus, Elephant, Scorpion, Walrus, Unicorn and Griffin.

## 0.47.0 - 2027-01-02

`!loot` can now find nothing: 25% of rolls by default, taken out of the $3-8 band so the better prizes keep their odds.

- `server/loot.ts`: `lootNothingPct` (0 to 100, default 25), the `nothing` roll outcome and its chat line ("opened the chest and found... nothing!"). The closing line doesn't name empty rolls, and says so when every roll was empty.
- `server/room-bot.ts`, `src/served/overlay-loot.ts`: an empty roll reaches the overlay as the prize `nothing`: the chest opens, a moth flutters to the viewer's fighter and "Nothing!" shows over them.
- `server/model.ts`, `server/config-roles.ts`, `src/admin/rules.ts`: the broadcaster-only setting, shown under Loot drops on the Rules tab.
- `tests/loot.test.ts`, `tests/channel-loot.test.ts`: the nothing band, its cap under streamer luck, the config range, and a nothing roll end to end.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: the setting and the updated odds.

## 0.46.0 - 2027-01-02

Chat boss fights: a mod or the broadcaster types `!boss` while live and everyone in chat types `!hit` to beat a giant together before time runs out.

- `server/boss.ts`, `server/room-boss.ts`: the six catalog bosses, fixed health from the last fight's distinct hitters, 5 hits per viewer 4 seconds apart for 10 to 30 damage, atomic win/time-out payout, the boss-only "Boss Slayer" title, silent cancels and loot drop exclusion; a `!hit` that cannot count is plain chat and uses no command limits.
- `site.config.js`, `cloudflare.config.ts`, `server/channel.ts`, `server/worker.ts`: `boss` channels flow to the Worker as `BOSS_CHANNELS` (production: the owner's channel, test: every channel).
- `src/served/overlay-boss.ts`, `src/served/overlay-boss-entrance.ts`, `src/served/overlay-boss-entrances.ts`, `src/served/overlay-boss-entrances-extra.ts`, `src/served/overlay-boss-particles.ts`, `src/served/overlay-boss-props.ts`, `src/served/overlay-boss-props-extra.ts`, `src/served/overlay-boss-name.ts`, `src/served/overlay-boss-sounds.ts`, `src/served/overlay-boss-paint.ts`, `src/served/overlay-demo.ts`: each of the six bosses plays its own entrance behind the fighters, built from who it is, then its name big for a moment and its name, health bar, `!hit` and time, throws tomatoes from each hitter, and plays the win or time-out ending; `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` (any of the six bosses; unknown plays Frost Dragon) plays a full local fight. `fx=off` removes the boss entrance particles, light, water, frost and recolor, boss jolts and boss knock-back while each boss still arrives in its own way, roars and gets its sign.
- `src/admin/rules.ts`, `src/dashboard/shop.ts`, `src/dashboard/state.ts`: the Chat boss settings group on the Rules tab and the "Boss Slayer" title tile in the shop.
- `scripts/lib/test-box.ts`: each box test job starts without the old test server state, so repeated runs on one day no longer hit the daily rank-reset limit.

## 0.45.0 - 2027-01-02

`!fray` and its timed reminder now invite people to the site instead of listing commands.

- `server/replies.ts`: `chatHelpText` names the asker and depends on whether they have a fighter; the new `chatReminderText` is the timed line.
- `server/room-bot.ts`, `server/channel.ts`: pass the asker's fighter, and whether duels are on.

## 0.44.7 - 2027-01-02

Two daily funnel counters on `/api/dev/stats`, to tell whether new chatters try to join and stop, or never try:

- `server/room-bot.ts`: `fray_reply` counts each `!fray` help reply the bot sends to chat (not the timed reminder, not `!fray on/off/debug`, not a reply held back by the 30 s cap).
- `server/room-routes.ts`: `new_chatter_fighter` counts each first-time fighter saved by a chatter whose sentry row is on their first stream (`streams_seen` 1).
- `docs/CONTRACTS.md`: both counters listed under `/api/dev/stats`.
- `tests/channel-bot.test.ts`: covers both counters and the cases they leave out.

## 0.44.6 - 2027-01-02

Hardening from the round-5 hunt: a channel moderator can no longer change economy, rank, loot or price config keys (or roll back config), the old-cookie migration only runs on page requests (so anonymous API requests with an old-name cookie no longer pay an AuthStore read each), and an owner-off channel still serves its public crown board.

- `server/config-roles.ts`: broadcaster/owner-only config key list and `restrictedConfigKeys`.
- `server/room-routes.ts`: mod `config` patches touching restricted keys and mod `rollbackConfig` answer 403 `broadcaster_only`; `server/developer.ts` owner dev settings pass `actorRole:"owner"`.
- `server/auth.ts`: `migrateSessionCookie` only runs for page paths.
- `server/worker.ts`: `heldOpen` includes `crown`.
- `docs/CONTRACTS.md`: config/rollback rows and cookie migration note.

## 0.44.5 - 2027-01-01

On-demand `!drop` loot drops opened by a moderator are capped at 10 per channel per UTC day (broadcaster not limited; automatic drops not counted), so a mod can no longer mint unlimited dollars and loot items through repeated `!drop` + `!loot` and bypass the mod gift limit.

- `server/loot.ts`: `MOD_DROPS_PER_DAY` and `modDropGate` (check/count in `loot_manual` by UTC day).
- `server/room-bot.ts`: `!drop` checks/counts for a moderator; `openLootDrop` records a mod drop only once its window opens.
- `server/channel.ts`: `loot_manual` table.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: cap documented.

## 0.44.4 - 2027-01-01

The home page video has a new ending.

- The video, from 48 s: the logo bounces on its notes, the line hits full screen word by word, and the stream on the end card switches to another arcade game on every beat until the cursor clicks pixfray.xyz. The music changes only there.
- `start/index.html`: plays `pixfray-one-pixel-5-web.mp4` and links `pixfray-one-pixel-5.mp4`. The earlier files stay in storage for a rollback.
- `public/assets/clips/one-pixel.jpg`: the poster shows the new end card.

## 0.44.3 - 2027-01-01

Small hardening fixes from the round-3 hunt: a made-up `oldName` can no longer bypass the 50 custom-command cap, the bridge quick `!give`/`!pay` path uses the same bot-target refusal as Twitch chat, a bridge line no longer marks `dev_chat` (so a later real Twitch reconnect does not drop a pending duel result), and a dev-token catalog/picker read is not stored in the colo cache.

- `server/room-bot.ts`: count only a real rename as freeing a command slot; one exported `botTargetRefusal` used by both chat paths.
- `server/local-chat.ts`: refuse bot-target gifts, and stop writing `dev_chat` for bridge lines.
- `server/worker.ts`: catalog/picker cache store honors `share`/dev-token.
- `docs/CONTRACTS.md`: write limits include `/api/sprite` and `/api/sprites`.

## 0.44.2 - 2027-01-01

Overlay-key hardening: the channel's overlay key is returned only to its broadcaster or the site owner (not moderators), can be rotated with the `rotateOverlayKey` admin action so old copied links stop being trusted, and live upgrades use a short per-isolate key cache with a 64-hex shape check so anonymous attempts do not read AuthStore on every request.

- `server/overlay-key.ts`: per-isolate cache (5 min present, 30 s absent), shape check before reads, compare-and-set first creation, `rotateOverlayKey`.
- `server/worker.ts`: `overlayKey` only for broadcaster/owner; new broadcaster/owner `rotateOverlayKey` action.
- `docs/CONTRACTS.md`: admin view, action row and `overlaykey:` record notes.

An untrusted `role=overlay` socket (no overlay key) now connects as an ordinary socket in every respect: it gets no welcome fight, does not mark the channel's overlay setup step, and is not treated as having asked for the overlay slot.

- `server/channel.ts`: `serializeAttachment` stores `overlay: protectedOverlay`; `welcomeFirstOverlay` runs only for a protected (trusted, keyed) overlay socket.
- `docs/CONTRACTS.md`: first protected overlay gets the welcome; untrusted sockets do not mark the step.

## 0.44.1 - 2027-01-01

Local bridge webhook lines go through the same chat command budget and durable dedupe as Twitch chat, stay silent when the bot is switched off, and mark local chat used so a later real chat connect never posts bridge duel results.

- `server/local-chat.ts`: ingest lines are admitted with `admitCommand` (per-chatter and 5,000/day channel caps) before any state write, released on error, and refused with `accepted:false`; quick and game commands obey `botEnabled`; local chat sets `dev_chat.used`.
- `server/ingest.ts`: passes `accepted:false` through on a refused command.

`GET /api/profile/:channel/others` answers repeated requests from a short per-viewer cache, so one signed-in account can't spend the shared Durable Object request quota by polling it; the cache clears on a profile save or channel change.

- `server/profile-elsewhere.ts`: 60 s per-viewer cache of the found looks, filtered per requested channel.
- `server/channels.ts`: channel generation counter bumped by `forgetChannel`.
- `server/worker.ts`: clears the viewer's cache after a profile save.

Protected OBS overlay slots now require the channel's unguessable overlay key: the admin view creates and returns it, the copied OBS link carries it as `/o/<channel>/<key>`, and the Worker passes `trusted=1` to the room only when it matches. Old `/o/<channel>` links keep working as ordinary overlay sockets.

- `server/overlay-key.ts`: lazy `overlaykey:<channel>` read/create and constant-time live-path check.
- `server/worker.ts`, `server/room-routes.ts`, `server/channel.ts`: trusted flag gates protected overlay slots.
- `src/obs-link.ts`, `src/setup.ts`, `src/served/*`: carry the key into the copied link and overlay socket.
- `public/_redirects`, `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: short link rule and docs.

Small hardening fixes: the overlay keeps platform channel keys instead of stripping them to a Twitch login (so a `kick:` channel will show its own state and chat), `siteOrigin` ignores inherited object keys, and the sign-in and owner dev routes canonicalize `?channel=` with `parseChannelKey`.

- `src/served/text.ts`, `src/served/arena-client.ts`, `src/served/overlay-stage.ts`: `channelKey` validates Twitch logins and `kick:` keys; the overlay uses the canonical key.
- `server/hosts.ts`: `siteOrigin` uses `Object.hasOwn` before reading `channelOrigins`.
- `server/auth.ts`, `server/developer.ts`: canonicalize channel input on `/auth/login` and `/api/dev` routes.
- `docs/CONTRACTS.md`: updated route rows and the `pauseChannel` note.

Viewer sprite pictures and walk sheets are cached for 60 s in browsers and at the edge instead of a day with `immutable`, so a sprite a moderator removes stops showing within a minute. The contract also notes that the edge rate-limit rule covers `/assets/clips/` and `/stream-avatars-alternative`.

- `server/sprites.ts`: viewer sprite and walk responses use `Cache-Control: public, max-age=60`.
- `docs/CONTRACTS.md`: sprite cache note and edge rate-limit rule paths.

Behind-the-scenes groundwork for supporting streaming platforms besides Twitch: platform-aware channel keys and user ids, an `ENABLED_PLATFORMS` switch, cross-platform access isolation and a normalized chat-event adapter. Twitch keys, sessions, rooms and behavior are unchanged, and no platform besides Twitch is enabled yet.

- `server/platforms.ts`: canonical keys (`<login>` for Twitch, `<platform>:<slug>` otherwise), prefixed non-Twitch user ids, per-platform capability flags and `isPlatformEnabled`.
- `server/chat-adapter.ts`: `NormalizedChatEvent` and `toRoomBotMessage`, which turns a platform event into the `BotMessage` the room already reads.
- `server/auth.ts`, `server/channels.ts`, `server/access.ts`, `server/request-auth.ts`, `server/channel.ts`, `server/worker.ts`: platform-aware channel records, broadcaster and owner checks, cross-platform write refusal, disabled-platform 403s, and Twitch-only guards for Helix account-age and chat-subscription checks.
- `docs/CONTRACTS.md`: §1 conventions and §2a registry notes for platform keys and the feature switch.

First slice of the opt-in Open Ingest / Local Bridge Webhook: streamers can forward `!` chat commands from YouTube, TikTok, Rumble or a local bridge into their existing PixFray room through a per-channel signed HTTPS webhook, with synchronous reply lines in the JSON and no Twitch behavior change.

- `server/ingest.ts`: sealed per-channel bridge secrets under `ingest:<channelKey>` (issue/rotate/read/clear), HMAC-SHA256 verification over `<timestamp>.<raw body>` with ±5 minute skew, payload validation and platform-prefixed user ids, per-isolate `messageId` dedupe, non-`!` line drop, and `POST /api/ingest/:channel` handling.
- `server/local-chat.ts`, `server/room-routes.ts`: shared local chat path for `/dev-chat` and the new Worker-only `POST /ingest-chat` room route, returning bot replies synchronously without posting to Twitch.
- `server/worker.ts`: ingest route before session/CSRF gates, and admin action `ingestSecret` (broadcaster or owner only) returning the secret once with its webhook URL.
- `server/auth.ts`: AuthStore allows the ~20-year expiry for `ingest:` records.
- `docs/CONTRACTS.md`, `docs/STREAMER_SETUP.md`: routes, admin action, storage record and a Local bridge setup section with request/signature examples and limits.

Multi-platform Phase 2: ChannelRoom's chat, live and account-age paths now go through the per-platform `ChatAdapter` instead of calling Twitch directly, and username/target parsing is platform-aware. Twitch behavior, keys and routes are unchanged; non-Twitch platforms without an adapter operation degrade safely with no Twitch Helix calls.

- `server/chat-adapter.ts`: added the Twitch adapter wrapping `sendChatMessage`, `checkChatSubscription`, `liveStream`, `accountCreatedAt`, `connectChat`, `disconnectChat` and `twitchUserId`, plus channel-routed helpers for sending, checking, live lookups and account age.
- `server/channel.ts`, `server/room-bot.ts`, `server/room-economy.ts`, `server/chat-source.ts`, `server/own-admin.ts`, `server/sentry.ts`: route per-channel Twitch operations through the channel's adapter; refuse chat connect/disconnect with a clear 400 when the platform has no chat lifecycle; own-admin opens the signed-in account's own platform channel key.
- `server/platforms.ts`, `server/room-shared.ts`, `server/game.ts`, `server/replies.ts`, `server/botcommands.ts`, `server/room-routes.ts`, `server/chat-budget.ts`, `server/worker.ts`, `src/channel-param.ts`, `src/served/overlay-sync.ts`: one home for platform login/target rules (Twitch strict; Kick accepts hyphens), applied to profiles, duels, looks, chat commands and `?channel=`.
- `tests/chat-adapter.test.ts`: Twitch adapter paths, fake Kick adapter routing with no Twitch fetch, safe degradation, and hyphenated Kick duels beside Twitch rejection.
- `docs/CONTRACTS.md`: §1 platform adapter and login rules, §8 module signatures.

## 0.44.0 - 2026-12-30

People who contribute to PixFray now sign a contributor agreement first. They keep their copyright, and the owner may license their work under other terms, including commercial ones.

- `CLA.md`: the agreement. `docs/CLA_SIGNATURES.md`: who signed. `CONTRIBUTING.md` and a pull request template say how.
- `scripts/ci-all-box.ts`, `scripts/lib/cla.ts`: `box tests`, which `main` requires, is posted as a failure when a commit author or the person who opened the pull request has not signed.

Streamers now agree to the Terms and Privacy page as part of a short, playful sign-up flow, and the agreement is saved by the server once per version.

- `server/terms.ts`: one `TERMS_VERSION` date constant, the saved `terms:<userId>` agreement record, and the broadcaster-only mod page notice fields and action.
- `server/sign-up.ts`: `/auth/confirm` reports `termsNeeded` and `termsVersion`, requires the current version in the yes when it is still needed, and saves the agreement with the sign-up. Missing or outdated versions are refused with a readable reason and nothing turns on.
- `server/worker.ts`, `server/auth.ts`: the admin page returns `termsNeeded` and `termsVersion`, accepts the `agreeTerms` action from the channel's own broadcaster, and the owner overview includes each channel's agreement summary. AuthStore accepts `terms:` records and `list("terms:")`.
- `src/start-pact.ts`, `src/start-pact.css`, `src/start-scene.ts`: the sign-up pact chat with the bot, three torches, the hold-to-seal wax seal with Terms and Privacy links, and a small arena clash when it stamps. It works by mouse, touch and keyboard, fits a phone screen and respects reduced motion.
- `src/admin/terms.ts`, `admin/index.html`, `src/admin/setup.css`: the calm broadcaster notice above the mod page tabs with an I agree button.
- `index.html`, `src/dashboard/save.ts`, `src/dashboard/fighter.css`: the signed-out viewer line "By signing in you agree to the Terms." on the fighter page.
- `terms/index.html`, `privacy/index.html`, `vite.config.ts`: the Terms page shows its version date, and the Privacy page explains the streamer agreement record.
- `admin/dev/index.html`, `src/dev.ts`, `src/parse.ts`: the owner channel table gains a Terms column showing Agreed, Older or Not yet from the existing channels answer.
- `start/onboarding/index.html`, `src/start-onboarding.ts`, `src/start-onboarding-3d.ts`, `src/start-tags.ts`, `server/hosts.ts`: sign-up is its own full screen at `/start/` with `?confirm=`, `?error=` or `?switch=`. The arena starts dark and brightens with each torch. `/start/` without them is counted, then redirects to `/`.

## 0.43.3 - 2026-12-30

PixFray moves from the MIT license to the GNU Affero General Public License, version 3 only. Anyone who changes PixFray and lets others use their copy must offer those people the changed source. Versions up to 0.43.2 stay under MIT.

- `LICENSE`: the AGPL-3.0 text. The MIT text moved to `docs/LICENSE_MIT.txt`, because it still covers the earlier code.
- `site.config.js`: the new `source` setting is where a copy's code is public. Every built page's footer links it as "Source".
- `README.md`, `package.json`, `docs/ASSET_LICENSES.md` and the Stream Avatars comparison name the new license. The character artwork stays CC0.

## 0.43.2 - 2026-12-30

The site and the home page video no longer call PixFray free, and the video's end card no longer names one platform.

- The video: the end card says "A game for livestream chat". Everything else is the same.
- `start/index.html`: plays `pixfray-one-pixel-3-web.mp4` and links `pixfray-one-pixel-3.mp4`. The earlier files stay in storage for a rollback. The lead line and both descriptions drop "free".
- `stream-avatars-alternative/index.html`: no "free" in the title, heading or text, and no price row or price source.
- `terms/index.html`: "a duel game for Twitch chat", without "free".
- `public/assets/clips/one-pixel.jpg`: the poster shows the new end card.
- `tests/public-pages.test.ts`: fails if a public page or the README calls PixFray free.

## 0.43.1 - 2026-12-30

With reduced motion on, the start page's scene stays exactly where it is. Redrawing it at a new size, or with a new name on a label, used to move its clock on by a millisecond, which shifted a fighter by a tenth of a pixel.

- `src/start-scene.ts`: those redraws no longer advance the clock.
- `tests/ui.ts`: a resize and back must leave every label in place. This was also why "nothing moves by itself" failed now and then.

The home page video now says what PixFray is. A viewer couldn't tell whether it was a game or a tool.

- `start/index.html`: plays `pixfray-one-pixel-2-web.mp4` and links `pixfray-one-pixel-2.mp4`. The new names keep the earlier files in place, so a rollback still plays the earlier video.
- The video: three captions changed, to "A game your chat plays on your stream", "Add it to OBS. You're live." and "A free game for Twitch chat". Length and sound are the same.
- `public/assets/clips/one-pixel.jpg`: the poster shows the new end card.

## 0.43.0 - 2026-12-29

Fighters can now bring up to three pets at the same time. Every fighter has one pet slot free. The second and third slots are bought with duel dollars, in order, and stay unlocked. Their boosts add up, on top of the channel's stat limit.

The lead pet is the first pet. Each brought pet stands on a spot around its fighter that the viewer chooses. There are six named spots: Behind, In front, On the shoulder, On the head, Floating above and Trailing far behind. Every spot mirrors when the fighter turns. Two pets never share a spot. Pets never cover the fighter's face, name, title, health bar, chat bubble, win taunt, crown or the weekly champion's mark. A hat, an accessory or a crown moves the spots on the head and above it, and the health bar and bubble move up only when a pet is really there. At the edge of the stage a spot with no room moves to a free one or to the other side, so no pet leaves the picture and pets never pile up. In a duel the pet in front never hides the opponent or the blows.

Without a choice, a pack stands around the fighter: the lead is Behind, the second is In front and the third is On the shoulder. A fighter with one pet and no choice is drawn as before.

On the Pets tab of the Fighter page, a small stage shows the viewer's own fighter and pets with the spots around it. Tap a pet (or its card), then tap a spot. Tapping a taken spot swaps the two pets. The chooser works by keyboard, each spot's name is said for screen readers, and a reset button puts the pets back on the default spots. The chooser works at phone width without sideways scrolling, and every target is at least 44 px. The choice is free for everyone with a pet, also with one pet. The change shows at once in the on-stream preview and is saved with the rest of the fighter. Changing only the spots is allowed during a duel, because it changes no boost.

The spots are saved as `petSpots`, a list of at most three spot ids for the lead, second and third place. It sits beside `pet` and `morePets` on profiles, builds, the save request, the profile answer, snapshots and looks. An unknown spot is refused as `unknown_pet_spot` and the same spot twice as `duplicate_pet_spot`; unknown or duplicated ids in stored data fall back to the defaults. A save that leaves out `petSpots` keeps the saved spots. When a pet is taken out or deleted, the others keep their own spots. When another pet becomes the lead, each pet keeps the spot it stood on.

- The 3D showcase and the practice duel keep the pet positions they had before.
- The demo duel on the overlay shows several different spots.

## 0.42.0 - 2026-12-29

A broadcaster's or mod's `!drop` opens a loot drop at once. It used to be refused for 5 minutes after any drop, automatic ones included. It also no longer costs the channel its automatic drop: one that falls due while a manual drop is open now comes about 15 seconds after it closes, where it used to be skipped for a whole interval.

One drop is still open at a time, and none opens while the stream is offline.

- `server/room-bot.ts`: the wait is gone from `openLootDrop`, and `postLootOpen` moves an automatic drop behind an open one.
- `lootDropWaitMin` is retired: dropped from saved configs, skipped in old versions, gone from the Rules tab.

## 0.41.0 - 2026-12-29

The first tab of the mod page is now the Control room. A streamer or mod sees the real stream overlay there and changes it from the same screen, without switching tabs. The Overlay box holds every overlay switch, the fighter size, the banner, and the OBS link. The picture is a muted live preview. It loads only while the tab is open and the browser window is visible, so it holds no connection when hidden.

Each overlay control now has one home on the Control room. The overlay switches were removed from the Rules tab, and the Overlay settings box was removed from Stream setup. Stream setup keeps the first-time steps and points to the Control room for overlay settings.

- `admin/index.html`: the Live tab is labelled Control room, with the overlay picture, Overlay box and moderation buttons at the top.
- `src/admin/control-room.ts`: mounts the muted preview iframe only while the tab is open and visible.
- `src/served/overlay-stage.ts` and `src/served/overlay-fx.ts`: the preview does not play sound.
- `src/admin/rules.ts`: the Overlay group is removed from the Rules tab.

The four tabs after the Control room on the mod controls page (`/admin/`) have a second layer. Each one gets a section switcher: a rail beside the section on a wide screen, one scrolling row of chips above it on a phone. A mod or streamer picks the thing to configure and sees only that, instead of a page of everything at once. The address names the section, so `#rules/shop` opens Rules at Shop, a reload keeps it, and going back to a tab in the same visit reopens the section left there. Old tab-only addresses still open their tab, at its first section.

Rules is still one form. Edits made in several sections are kept while switching, one Save writes them as a single version, and Discard drops them all. A section with unsaved edits or a wrong value says so in the switcher in words, and an error in a section that is closed names the field and leads to it. The switcher also shows what needs attention without opening anything: how many viewer sprites wait for review, and on Stream setup how many steps are undone or whether chat is disconnected. A section a channel or a mod's rights hides is absent from the switcher too, and permissions are unchanged.

The sample stream and the test chat stay beside the setup steps, where they help, and stop running while another section is open. The offline `!daily` test, the trouble notes and Turn PixFray off sit together under Help & power. Long explanations are cut to one line, with the rest behind a closed More. Nothing was removed, and no control changed what it does.

- `src/admin/sections.ts` and `src/admin/sections.css`: the one section switcher, used by all four tabs.
- `admin/index.html`: Players, Rules, Characters and Stream setup split into their sections.
- `src/admin/state.ts`: the `#<tab>/<section>` address, the last section per tab for a visit, and old tab hashes.
- `src/admin/rules.ts`: one form across the Rules sections, with a per-section edited or error mark.
- `src/admin/setup-side.ts` and `src/admin/stream.ts`: the sample stream and its refresh pause off screen.

## 0.40.0 - 2026-12-29

A one-minute PixFray video on the home page, between the arena and the setup steps. It loads only on press.

- `start/index.html`, `src/start.css`: the video section and a link to the full-quality file.
- `site.config.js` `media`: the public R2 bucket the video plays from; it is too big for the site's own files.
- `server/security.ts`, `public/_headers`: `/` and `/start/` alone may play media from that origin.
- `public/assets/clips/one-pixel.jpg`: the poster.

A static comparison page for streamers who look for a Stream Avatars alternative, with a dated, sourced table that says where Stream Avatars is better. The page has a pixel-gradient seam and a 17-second duel clip that loads only on press. The start page links to it from its setup section.

- `stream-avatars-alternative/index.html`: the page and its head tags.
- `src/alternative.css`: the page styles and the pixel-gradient bands.
- `public/assets/clips/`: the duel clip and its poster.
- `start/index.html`: one quiet link in the setup section.
- `server/hosts.ts`: the page is a public page.
- `server/worker.ts`: the trailing-slash redirect.
- `server/clips.ts`: byte ranges for the clip, which iPhone Safari needs to play it.
- `cloudflare.config.ts`: the page routes.
- `public/_headers`: the page security headers.
- `DESIGN.md`: the pixel-gradient rule.

## 0.39.0 - 2026-12-29

The fighter size moves from the OBS link to a channel setting, `overlaySize` (24 to 96, default 60). Streamers and mods can resize fighters live from the mod page while the overlay is open. A link with a valid `size=` keeps that size; a link without one follows the channel setting within seconds, with no reload. A `size` that is present but not a number counts as absent.

- `server/model.ts`: `overlaySize` in DEFAULT_CONFIG.
- `server/game.ts`: `overlaySize` in CONFIG_CHECKS, rejected as `invalid_config_overlaySize` when out of range.
- `src/parse.ts`, `src/served/parse.ts`: parse `overlaySize` from the page and the overlay snapshot.
- `src/served/text.ts`: `DEFAULT_SIZE`, `parseSize` and `effectiveSize` resolve the link's `size=` against the channel setting (clamped 24..96, default 60).
- `src/served/overlay-stage.ts`: `size` is a live value; a setter updates it, re-clamps x, trims the stage cap and redraws.
- `src/served/overlay-duels.ts`: meet points of a running duel are re-fitted in place, without restarting the duel.
- `src/served/overlay-welcome.ts`: welcome zoom refreshes on a live change.
- `src/served/overlay-sync.ts`: applies `overlaySize` from each snapshot.
- `src/obs-link.ts`: `overlay` and `drop` now use `/o/<channel>` (redirecting with `arena=1` and no `size=`), while `preview` and `demo` keep `/overlay.html` with `arena=1` (and `demo` keeps `size=`).
- `src/setup.ts`, `admin/index.html`, `public/dashboard.css`: the Character size slider and Small / Medium / Large tiles save the channel setting; Medium is 60 px.
- `src/admin/arena.ts`, `src/admin/picks.ts`, `src/admin/chat-lines.ts`: the slider and tiles save through the same path as the other picks, and the live refresh does not move the slider while it is being used.

Streamers can hide the whole OBS overlay at once from the mod page, and the page hands out the short overlay address.

- `src/served/switches.ts`: new first overlay switch `overlayShown` (param `show=0`, default on) hides everything
  drawn or played on the overlay while it stays connected, keeps duels, chat commands, loot and ranks working, and
  shows the present moment when turned back on.
- `src/admin/arena.ts`, `admin/index.html`: a notice above the mod page tabs while the overlay is hidden, with a
  **Show overlay** button.
- `src/obs-link.ts`: `overlay` and `drop` now hand out `/o/<channel>` (with OBS's `?layer-*` fields on `drop`),
  while `preview` and `demo` keep `/overlay.html` with `arena=1`.

## 0.38.1 - 2026-12-29

The overlay gets a short address, `/o/<channel>`. The mod page still copies the long link; it starts handing out the short one in a later release, so a copied link works on every version that is live at the time.

- `public/_redirects`, `public/_headers`: `/o/<channel>` redirects to `/overlay?channel=<channel>&arena=1`, with noindex headers.
- `tests/staging-check.ts`: follows the short address on the test site.

## 0.38.0 - 2026-12-28

The 3D arena page is now the home page, and the example duel sits above the channel list.

- `server/worker.ts`: `/` and `/index.html` without `?channel=` serve `start/index.html` with `START_CSP`; `/play/` serves `intro/index.html` with `PAGE_CSP`; `/intro/` moves to `/`.
- `public/_headers`, `server/hosts.ts`: `/` uses `START_CSP`; the sitemap lists `/` and omits `/start/`.
- Shared headers, footers and metadata: "Pick your fighter" links to `/play/`, "For streamers" to `/start/`; `/` has site-root canonical and og metadata, `/play/` its own.
- `index.html`, `src/dashboard.ts`, `src/dashboard/picker.ts`, `public/dashboard.css`: removed the unused home `#pick` section, `pickChannel` call, 3D picker island and dead styles.

## 0.37.4 - 2026-12-28

The weekly crown race winner now stands out from the shop Crown hat and the buyable Champion title: a longer
tag, a dark-outlined crown and a stronger crisp pixel glow behind the fighter.

- `src/served/crown.ts`: 15x8 outlined crown sprite, cached pixel-band glow sprite with pixelated blitting, `CHAMPION_TITLE` and `clampLabelX`.
- `src/served/overlay-draw.ts`: draws the glow behind the fighter, uses the `WEEKLY CHAMPION` tag in champion gold and clamps the wider title inside the screen edges.
- `docs/DUELS.md`: names the `WEEKLY CHAMPION` tag.

## 0.37.3 - 2026-12-28

The daily totals no longer lock people out of what they need most.

- `server/ratelimit.ts`: past 1000 admin changes a broadcaster can always turn PixFray off, and back on 5 times that day.
- `server/channels.ts`: an off or on that changes nothing saves nothing.
- `server/auth.ts`: past 50 sign-ins the site owner and the reconnect links get 10 more sign-ins that day.
- `Retry-After` follows the day that was counted, every sign-in refusal is logged, and a refusal moves no old cookie.

## 0.37.2 - 2026-12-27

Accounts now have a daily total of 300 changes (1000 for admin changes) and 50 sign-ins, on top of the 30-a-minute limit. A channel can reset all ranks 5 times a day.

The release scripts now refuse a linked or folder entry in `changes/` that is named like a fragment, and print the
error with control codes escaped. `release:cut` writes nothing when it refuses. The dry run prints the CHANGELOG entry
with control codes escaped too. The deploy guard and `devtools` error bodies and `logs` cf errors also print outside text escaped. A
deploy reads a version's `cloudflare.config.ts` from git only when its commit is a plain hex sha.

- `scripts/lib/changes.ts`: `pendingFragments` throws on a non-regular `.md` entry.
- `scripts/cut-release.ts`, `scripts/deploy.ts`, `scripts/devtools.ts`, `scripts/logs.ts`: outside text goes through `terminalSafe`.
- `scripts/lib/deploy.ts`: `liveConfigAt` checks the sha before `git show`.

A folder or link in `changes/` that is named like a fragment no longer stops a staging deploy. Production still refuses it.

- `scripts/deploy.ts`, `scripts/lib/deploy.ts`: `localRefusal` reads `changes/` for a production deploy only.

## 0.37.1 - 2026-12-27

Cheaper reads for the crown board.

- `server/crown.ts`: each fighter's week is kept added up in `crown_totals`, so the board, a fight's result line and `!daily` read the totals instead of every fight. A fight is still counted only once chat has seen its result.
- The crown board is saved in `kept_rows` like the leaderboard, and `GET /api/crown/:channel` is kept 10 s in the edge cache.
- `server/worker.ts`: the crown, state, looks and catalog reads keep one edge copy per channel (looks: per channel and login list).
- The mod page's list of fighters out of the race looks up only those fighters.

## 0.37.0 - 2026-12-27

A weekly race gives regulars a reason to fight again: ranked duels score crown points, and last week's winner wears a
crown on stream for the whole next week.

- `server/crown.ts`: points per duel (3 for a win, 1 for a loss, a pair's first 3 fights a day), the week (Monday 00:00
  UTC), places, last week's winner and the once-a-week chat line. New tables `crown_points` and `crown_said`.
- `server/room-economy.ts`: `settleDuels` pays the dollars and scores the crown; both places that finish duels call it.
- `server/replies.ts`: the crown part of the result line, of `!daily` and the new-week line.
- `crownOut` admin action and a form on the mod page: a mod takes a fighter out of the race or puts them back (table
  `crown_out`).
- `GET /api/crown/:channel`, and `crown.championId` in the snapshot.
- `src/served/crown.ts`: the crown and its glow, worn on the head in place of a hat.

Token renewal, the developer channel switch and promote no longer misreport or misroute when Twitch or GitHub fails.

- `server/auth.ts`: a Twitch 5xx, a network error or two renewals at once no longer say the broadcaster must reconnect. Only a definite refusal re-reads the stored token, and it asks for a reconnect only when that token is still refused.
- `server/developer.ts`: `?channel=` is lowercased, and an unknown channel is refused with 404 `unknown_channel` before the route runs. Backups, export and restore read `?channel=` themselves and keep their own rules.
- `server/developer.ts`: `promote` refuses an already-merged pull request with no merge commit (409 `merge_commit_missing`), and a deploy that fails after the merge says `merged`.

Fixes from the page audit (bugs 33 to 38).

- `src/admin/state.ts`: a live snapshot that connects or disconnects chat now updates `chatStatus`, which the mod page reads first, and reloads at once. A failed leaderboard read keeps the rows already on screen instead of clearing them.
- `src/dev.ts`: the promote form trims its inputs and refuses a PR number that is not a whole number of 1 or more, or a percentage outside 1 to 100, before it asks to confirm.
- `src/fighter3d.ts`: the rival fighter no longer collapses on the first duel frame. It stands apart and faces the viewer's fighter before the command, and stays until the winner is called. The gather-in ramp is gone.
- `src/intro/main.ts`: a fighter with no sprite cells is skipped instead of crashing the intro.
- `src/served/overlay-sync.ts`: a missing revision no longer becomes 0 for the arena; the metadata or snapshot revision is used, else the old value stays.

Script fixes from the slop audit: the scripts refuse bad input instead of running on it, and a box run with no start line no longer reruns in Chromium.

- `scripts/lib/box-browser.ts`: `fallsBack` does not rerun a 0 exit with no start line (NO BOX); real failures still fall back.
- `scripts/devtools.ts`: the production guard is `productionRefusal` from `scripts/lib/staging-check.ts`, so every spelling of the production host is refused.
- `scripts/lib/changes.ts`: `2027-02-31` and `2027-13-01` are refused for `--date` and fragment dates through one `realDay` helper.
- `scripts/lib/deploy.ts`: `dirtyFiles` names the new path of a `R  old -> new` rename.
- `scripts/lib/png-io.ts`: a palette index equal to the entry count fails with `bad PNG palette index N`.
- `scripts/lib/staging-check.ts`: `--channel`, `--channel=` and `--chat-channel` with no value are a usage error.
- `scripts/release.ts`: `rollback --percentage` and `deploy --version` are refused.
- `scripts/sprite-score-tap.ts`: the body is built before `writeHead(200)`, so a failed build no longer throws after headers are sent.
- `scripts/agent-rules.ts`: `order-by-tiebreak` also reads a quoted (`"created_at"`) or camelCase (`createdAt`) single sort key.

Server fixes from the slop audit: a failed point reward is undone, a degraded answer is not kept at the edge, and a few error paths give their budget back.

- `server/dedupe.ts`, `server/chat-budget.ts`, `server/channel.ts`: a command that fails after its message is claimed gives its slot back to the chatter and channel day budgets (`releaseCommand`); `releaseMessage` returns the day count only for a message counted today.
- `server/discord.ts`, `server/feedback.ts`, `server/sentry.ts`: pings held back for a post that wasn't sent go back to the limiter (`giveBack`).
- `server/sprites.ts`: a sprite redraw whose quota answer isn't JSON is a 502 `ai_failed`, and a refused or failed quota refund is logged.
- `server/worker.ts`: a point reward is read before it is created and is undone when the room refuses it or fails; the built-in catalog read is logged when it fails; `/api/picker` and `/api/catalog` don't store a degraded answer at the edge.
- `server/edge-cache.ts`: `store` may be a function, checked when the answer is ready.
- `server/catalog.ts`: the built-in catalog read and the `/play/` picker, moved out of `server/worker.ts` (now under its size baseline); a profile save whose avatar can't be checked because the built-in list is unreadable answers 503 `catalog_unavailable`, not `unknown_character`.
- `server/upgrades.ts`: a non-string `hat` in a profile save is `invalid_profile`, not `hat_locked`.
- `docs/CONTRACTS.md`: the rows for those answers.

The deploy wrapper's `--soak` check and its health waits share one loop. The soak still pins each live version's header on every read, needs 3 matches in a row, and stops after 60 s with the same message.

- `scripts/lib/health.ts`: `healthRead` and `healthStreak` (the one streak loop, with the clock and fetch passed in for tests) and `pinnedReadFailure`, moved out of `scripts/deploy.ts`.
- `scripts/deploy.ts`: `settle` and `healthCommit` are gone; `waitForHealth` and the soak call `healthStreak`.
- `tests/health.test.ts`: the pinned header, the 3-in-a-row rule, the 60 s stop and the soak message.

The page tests on the boxes finish about 9 s sooner, and the check that compares Blood Browser with Chromium is back at full size.

- `scripts/lib/ui-box.ts`: a full run starts one dev server per box through `scripts/ui-ready.ts`, not two with a seeding step between them that `tests/ui.ts` never needed. It never uses a server from an earlier run.
- `tests/browser-match-page.ts`: 200 frames at 400 px again. Every graphics call is still made and compared, but only the frames around the 5 compared pictures are drawn, so it takes 21 s instead of 41 s.

Rerunning one page test on a box (`bun run test:ui:box <line>`) takes about 3 s instead of 18 s, because the dev server stays on between runs.

- `scripts/ui-ready.ts`: starts the server, or uses the last one again, then runs the tests.
- `scripts/lib/ready-server.ts`: any edit the server could serve or run gives a new server; edits to tests and docs don't.
- `scripts/lib/ui-box.ts`: a line run no longer builds the site, which `tests/ui.ts` never reads. `UI_LINES` is gone.

Tests: the fake site drops a reply table nothing filled, and the two test files that start a tool as a child process share one runner.

- `tests/run-child.ts`: the shared runner, used by `tests/site-check-fake.ts` and `tests/tool-speed.test.ts`.
- `tests/site-check-fake.ts`: a chat word such as `constructor` now gets the plain "ok" reply; before, the empty table matched a built-in function and the answer was `replies: [null]`.

Removes unused code, CSS and markup left over from earlier layouts. Nothing a player or streamer sees changes.

- `admin/index.html`, `admin/dev/index.html`: dropped the unused ids and `data-design` attributes; the upload box mount point comment now names `mountUploads()`.
- `public/dashboard.css`, `public/dev.css`: removed the unused `.grid-2`, `.grid-3`, `.toggle` and `.invite-note` rules and the `fighter-card` outline offset; `#sprite-walk-note` is now a class.
- `src/served/*.ts`, `src/intro/*.ts`, `src/rig.ts`, `src/gridcut.ts`: removed unused exports, fields, comments and the unused sound helpers.
- `src/sprite-maker.ts`: the walk reset paths share `cancelWalk()`.
- `src/autosprite.ts`, `src/dashboard/practice-view.ts`, `src/dashboard/practice.css`: removed an unused parameter, a duplicate composeLook call and a redundant practice layout rule.
- `docs/CONTRACTS.md`, `DESIGN.md`: references to removed names now name the live ones.

Behind-the-scenes cleanup of the scripts and their libraries, with no change to what the scripts do:

- Removes unused exports, duplicate helpers and stale comments.
- The rollback commands share one text (`rollbackBase`).
- The tap model and the pose model share one download, size and SHA-256 check, cache and error path (`cachedModel` in `scripts/lib/model-file.ts`), with a fake-fetch test in `tests/cached-model.test.ts`.

Behind-the-scenes cleanup in the server. Behaviour is unchanged.

- `server/`: removes the `SEND_HEADER` alias (senders use `INTERNAL_HEADER`), the `DUELS_PER_DAY` re-export from `chat-budget.ts`,
  the `parseRoomDevLive` and `chatReminderText` aliases, and the unused exports, `boostText` copy in `pets.ts`, and the `now`
  argument of `resetWaitMs`. Other helpers are now module-private (`SITEVERIFY`, `BODY_LIMIT`, `DAILY_ALERTS`, `flushCounts`).
- `server/`: the `lootDue` `now` argument has no default; the `!help` reminder uses `chatHelpText`; `cleanAbility` uses the shared `isAbility` from `parse.ts`.
- `server/`: duplicate integer checks dropped in `points.ts` (`rewardProblem` already checks them) and `room-economy.ts` (`give`); the
  `Couldn't reach Twitch` reply is one constant in `replies.ts`; `parseCfEnvelope` merges its undefined and null branches.
- `server/`: `roomExport` counts inline; `game.ts` drops a ternary with equal branches; `auth.ts` drops a repeated `ctx`/`env` assignment.
- `server/`: pets use `slugId` from `uploads.ts` in place of a copy of its slug code; `UploadsContext` is `PetsContext`; `str` lives in `parse.ts` and `fail` in `http.ts`, shared by `points.ts`, `eventsub.ts`, `developer.ts` and `developer-restore.ts`; `developer.ts` parses stored JSON with `parseText` in place of a copy; the upgrade budget loop drops a `break` it can't reach.
- `server/room-shared.ts`: `randomHex` is `hex` from `digest.ts` over 24 random bytes, one copy of the hex code; the digits are unchanged.
- `docs/LIVE_FIX.md` names the header as `INTERNAL_HEADER`; the analytics cap comment says 1,000 a day, matching the constant.

Test helpers: one shared copy of the fake edge cache (tests/fake-edge-cache.ts) and of the room-read helpers (tests/channel-room.ts), one shared signed Eventsub request builder (tests/eventsub-request.ts) for the points and owner tests, one shared figure module (tests/rig-figure.ts) for the walk and rig tests, and one shared fake box helper (tests/fake-box.ts) for the ui-box-flow and shots-box tests. The worker test's dev request takes an explicit method. The rig's diffFraction is exported from src/rig.ts so the rig test checks the product function. Removes duplicate and dead test code; no test was deleted or weakened.

Test cleanup: removes filler from the test files and helpers (unused code, duplicate checks, a self-comparing assert and a few comments) and makes the bot check-in test assert bob's replies on streams 4 and 6. No server code changed.

- `tests/agent-rules.test.ts`: the `--update` test seeds its repo through a shared `writeRepo` helper that `lint()` also uses.
- `tests/chat-budget.test.ts`: a `restartOf` Proxy replaces the `as` cast that simulated a restart.
- `tests/dedupe.test.ts`: `rowsOf` takes the SQL handle directly; the unused `rows` const is gone.
- `tests/auth-scale.test.ts`: drops the `shardOf` self-comparison; the recorded-shard asserts already check stability.
- `tests/channel-chat.test.ts`: retitles the legacy-hints test to match what it checks and drops the trailing `!checkin` reply check, which the longer check-in case covers.
- `tests/channel-bot.test.ts`: drops the `!give` dollars check; the `!fray spar` line stays.
- `tests/channel-loot.test.ts`: retitles the Twitch-refusal test to "stays pending and holds the next drop" and drops its retry block.
- `tests/channel-shop.test.ts`: drops the `!stats` notice checks and a repeated "deleted profile" purchase check.
- New `scripts/lib/git-env.ts` (`gitFreeEnv`), used by `tests/strict-check.test.ts` and `tests/deploy.test.ts`, which each had a copy.
- New `scripts/lib/free-port.ts` (`freePort`), used by `tests/chrome.ts` and `scripts/build-thumbs.ts`, which each had a copy. Behaviour change: the shared probe rejects when it cannot listen, where the `tests/chrome.ts` copy did not handle that error.
- `scripts/lib/staging-check.ts`: exports `jsonOf`, moved from `tests/staging-check.ts` and `tests/prod-check.ts`, which both import it now.
- `docs/DEVELOPMENT.md`: names the shared `gitFreeEnv` module.
- `tests/dev-api.test.ts`: the backup-flow double is one `flowStub` that records what `create` receives; the pull-request helper calls the module's `pullAnswer`; one duplicated comment is gone.
- `tests/hardening.test.ts`: the worker-fakes imports are one import statement; the unread request log in the in-memory auth setup is removed.
- `tests/loot.test.ts`: `noRecolor` omits `recolorPrice` from `PRICES` instead of copying the other seven prices.
- `tests/overlay.test.ts`: one `channels()` helper parses the hex channels for both `luminance` and `hue`, which lose their own casts.
- `tests/overlay-bench.ts`: the `--height` option stays (the viewport height defaults to 1080 px).
- `tests/security.test.ts`: `environment()` no longer returns its unused `ctx`.
- `tests/sentry.test.ts`: a `liveWarm` helper replaces five of the `devLive` and `warmUp` pairs.
- `tests/intro-load.ts`: an `openAt1440` helper builds the context, page and error list for the three checks; the `.jpg` content-type entry is removed (the repo has no `.jpg` assets).
- `tests/staging-check.ts`: the one-and-a-half-second wait after the restore check runs only after the undo read.
- `tests/game.test.ts`, `tests/browser-parse.test.ts`, `tests/setup-steps.test.ts`: one assertion message reworded, one split call, and one single-case loop replaced by a direct assertion.
- `tests/test-box.test.ts`: the `node:path` imports are merged.
- `tests/arena-client.test.ts`: one comment moved next to its code.
- `tests/channel-room.ts`: helper types are no longer exported.
- `tests/ui.ts`: a `holdTapWorker` helper replaces four copies of the tap-worker gate; `addProbe` takes its page, so the demo probe waits for the iframe load like the live one.

The 3D sign-up page runs smoother on slow computers. Simulated on one Mac, not on real slow machines.

- `src/intro/voxels.ts`: cubes at rest are no longer placed again on every frame, and a fighter builds without a list
  per pixel. The home page and the fighter page share it.
- `src/start-pace.ts`: a weak graphics card loses smooth edges first, then resolution. A slow processor keeps the sharp
  picture, since a smaller one doesn't help it. A picture made smaller by a busy moment can grow back once.
- `src/start.ts`: a browser that draws without a graphics card gets the pictures at once and downloads no 3D code.
- `src/start-scene.ts`: the graphics programs are built before the first drawing, while the page still answers.

The browser tests run faster and no longer fail at random, and 77 repeated tests are gone.

- 77 tests are deleted because other tests do their job. For each, at least one break in the code it was for was tried,
  and a test that stays noticed it. A reviewer then read all 77 and found nothing that only they guarded.
- Trims in the tests that stay: asserts that only checked the test's own stub or repeated another assert, screenshots
  nobody compared, fixed sleeps, and loops that ran the same case many times.
- `tests/seed-local.ts` puts the test logins in the right local database. Box runs failed once the one a box kept was over
  6 hours old.
- Four tests that failed at random are fixed. Blood Browser can report an iframe's load as the page's own, and
  Playwright then waited 30 s for a page load that never came (`scripts/lib/box-browser.ts`). The click on the home
  page's Rules link now waits until the link stops moving (`tests/ui.ts`). `tests/faster-box.test.ts` tries again when
  it can't delete its temp folder yet.
- `src/intro/chat.ts`: the fourth was a real bug. With reduced motion, a rounding error could show the home page's duel
  just before its end; it now always shows the finished duel.
- `scripts/lib/ui-box.ts`: each box of `bun run test:ui:box` runs four tests at a time, not two. The run takes about
  55 s.

The tap and pose workers load their MediaPipe model through one shared module, `src/worker-model.ts`. The fetch with its size and SHA-256 check, the blob URL open, and the GPU-then-CPU start are the same code in both; each worker keeps its own model address, size, hash and class.

- `src/worker-model.ts`: `checkedModel` and `openTask`, moved out of `src/tap-worker.ts` and `src/pose-worker.ts`.

## 0.36.1 - 2026-12-27

Git hooks now run from a folder inside the git directory, so a branch that adds a hook file to `.githooks/` cannot run it on checkout.

- `scripts/install-hooks.ts`: points `core.hooksPath` at `<git dir>/pixfray-hooks/`, which holds two shims (`pre-commit`, `pre-push`) that run the checked-out `.githooks/` scripts. A failed step prints one line and leaves the setting unchanged.
- `tests/install-hooks.test.ts`: runs the hooks in temp repos, including a linked worktree and a branch that adds hook files.
- `docs/DEVELOPMENT.md`: where the hooks folder is and why.

- The arena drops connections that keep sending data after being closed.

## 0.36.0 - 2026-12-27

The sign-up page is a scroll through five scenes of a live 3D arena: a duel under the name someone types, two chatters
fighting, a loot drop, a raid, and the sign-in again.

- `src/start-scene.ts` draws the arena with the home page's world and voxel fighters; `src/start-props.ts` holds its
  chest, cubes and effects. It draws only while on screen.
- `src/start-pace.ts`: a slow machine gets a smaller picture first, then stills. No WebGL, a lost graphics context, art
  that can't load or a short window gets the same stills (`public/assets/scene/start-*.webp`). Reduced motion gets one
  still per scene.
- `src/start-duel.ts`: reads the channel name (a name, @name or twitch.tv link) and plans a duel in the game's ranges.
- `src/start.ts`: the channel question and sign-in problems take the first scene. Sign-in, confirm, switch account and
  the Turnstile check work as before.
- `start/index.html`: a link preview with its own picture, `og-start.png` (`scripts/og-image.ts`). The page has no
  **Pick your fighter** button.

## 0.35.18 - 2026-12-27

The `/play/` channel list answers at once from its stored copy while a new one is made behind it.

- `server/edge-cache.ts`: `edgeCached` takes `stale`. A copy past its time but younger than `stale` goes out at once and
  one refresh per isolate runs behind it; a failed refresh is logged and keeps the old copy without extending it.
- `server/worker.ts`: `/api/picker` uses it for 2 minutes, and no longer keeps its answer for a minute in the isolate, so a
  refresh always asks the rooms.
- `docs/CONTRACTS.md`: a channel that was turned off can stay listed for at most 5 minutes (it was 4.5).

The built character sheets (`/assets/<name>.png`, 194 files) now ship as lossless WebP under the same URLs, so the
download drops from 18,975,002 to 13,440,242 bytes. The build encodes them in `scripts/lib/webp-sheets.ts` after the
client bundle is written, and checks each one decodes to the same pixels as its PNG. Encoded files are cached in
`node_modules/.cache/webp-sheets` by content hash. `public/_headers` sends `Content-Type: image/webp` for those paths;
the cache rule is unchanged.

- `vite.config.ts`: the `webpSheets` plugin runs on `closeBundle`.
- `public/_headers`: `Content-Type: image/webp` on `/assets/:name.png`.
- `package.json`, `bun.lock`: `sharp` 0.35.5 as a dev dependency, the version already in the lockfile.

## 0.35.17 - 2026-12-27

The bot account's Twitch line allowance is shared by every channel it talks in. Before each line goes to Twitch, the
Worker now takes a slot from that shared budget (18 lines per 30 s), so one busy channel can't use up the lines
other channels need. A line over the budget is not sent and shows as a dropped reply. Quiet channels see no change.
For 30 s after the budget's object starts, 5 of the 18 lines count as already sent, so a restart can't break the limit.
Channels where the bot is a moderator, the broadcaster or a VIP get a bigger share of the budget: while the shared
total is under 75 lines per 30 s they always get their reply, from 75 they get up to 3 lines each, and nothing once
the total reaches 95, because Twitch lets a moderator post more often.

- `server/bot-lines.ts`: the budget's decision and its saved 30 s window.
- `server/auth.ts`: `AuthStore.botLine` and `AuthStore.botModerated`, the budget's named object `bot-lines`.
- `server/eventsub.ts`: `sendChatMessage` takes a slot before each post; `bot_busy` drop text; each chat line reports its channel's moderator status.
- `server/room-bot.ts`, `server/channel.ts`: room results and reminders go through `sendAsBot`, marked as system lines.

A pull request merges only after its last commit passed every box test.

- `scripts/ci-all-box.ts` posts its result on the commit on GitHub as `box tests`, which `main` requires. A commit that
  already passed is not tested again; a second run only posts the pass.
- `tests/pass-record.test.ts` finds Bun's own path, so a wrapper named `bun` on PATH no longer makes it loop forever.
- `docs/DEVELOPMENT.md` and `docs/LIVE_FIX.md` say when to run it.

The edge rate limit now counts the old webhook address `/api/eventsub` like every other API path; Twitch posts to the
private address instead. The docs and the site checks' pacing say so.

- `docs/CONTRACTS.md`: what the edge rule covers.
- `scripts/lib/site-check.ts`: `edgeCounted` counts `/api/eventsub`.

## 0.35.16 - 2026-12-26

New Twitch subscriptions for chat and channel point rewards use the private webhook address. A subscription already on the
old address keeps working; it moves when its channel reconnects chat or its reward is set up again.

- `server/eventsub.ts`: `connectChat` creates on the private address and keeps an enabled subscription on either address, one at a time.
- `server/eventsub.ts`: Connect chat stops with an error, and changes nothing, when Twitch's list is cut off and shows no working subscription.
- `server/eventsub.ts`: Connect chat no longer deletes the subscription it keeps when Twitch lists it twice.
- `server/points.ts`: `createReward` subscribes on the private address.
- `server/eventsub.ts`: a Twitch answer without a subscription list, or none within 5 seconds, reads "unknown" in diagnostics
  instead of 0 or a page that never loads, and the hourly check no longer takes such an answer for a lost chat connection.
- `server/private-path.ts`: masks the private webhook address in error reports and in what `scripts/logs.ts` prints.
- `docs/CONTRACTS.md`, `docs/TWITCH_SETUP.md`: the two addresses and which one new subscriptions use.

A channel restore that stalls for over two minutes no longer replaces the undo point of a newer restore. It checks its
lock again before it writes the record, and tells the owner page when its own undo point wasn't saved.

- `server/developer-restore.ts`: `keepRestoreLock` runs just before the record write.

`bun run ci:all:box` runs everything a pull request needs on cloud boxes, with one command.

- `scripts/ci-all-box.ts`: `ci:box`, `test:all:box` and `test:ui:box` side by side, one result for the commit.
- `tests/twitch-loop.ts` (sign-up to the first answered `!fray`, with a stand-in for Twitch) is now part of `test:all` and
  `test:all:box`. Its address rule has no port, so it works in Blood Browser too.

## 0.35.15 - 2026-12-26

Twitch can now call a second, private webhook address that the Worker accepts next to the old one. The owner's
diagnostics page shows that address and counts the chat and reward subscriptions still on the old one.

- `server/eventsub.ts`, `server/worker.ts`: the private address `/api/eventsub/<32 hex>`; other paths under `/api/eventsub/` are 404.
- `server/developer.ts`: `eventsub` in `GET /api/dev/diagnostics`.

## 0.35.14 - 2026-12-26

Log lines and script output from `scripts/logs.ts`, `scripts/ops.ts` and `scripts/devtools.ts` now show a newline,
a tab or a terminal control code in a log message or a reply as a visible escape (`\n`, `\t`, `\u001b`). One log
entry always prints on one line, and a message from chat or a remote reply can't clear or recolor the terminal. Text in
other languages and emoji print as before. A multi-line stack trace now prints on one line with `\n` between its lines.

- `scripts/lib/terminal-text.ts`: the shared escape for one terminal line.
- `scripts/logs.ts`: the kind, message and JSON fields of each line.
- `scripts/ops.ts`: the channel name and chat error in the `postdeploy` status lines.
- `scripts/devtools.ts`: bot replies and the network text it prints.

Daily backups log a failure of their list or prune step (as a Worker error, before the Workflow instance errors), and
run before pruning the report of failed rooms, so a failed prune no longer hides which rooms failed. A same-day cron
retry now backs channels up itself when today's Workflow instance already errored or was terminated; a running,
queued or complete instance still counts as today's backup.

- `server/backup-workflow.ts`: `failedStep` logs the list and prune failures; `startBackupFlow` reads the status of an existing same-day instance.

Chat no longer drops when Twitch's subscription list is long. The hourly check read only the first 10 pages of the
app's chat subscriptions, so a channel further down the list looked missing: its chat disconnected and any open duel
was cancelled. Now a channel that isn't in a list that was cut off is left as it is.

- `server/eventsub.ts`: `listChatSubscriptions` reports whether it read the whole list; `checkChatSubscription` answers
  `null` (no change) for a channel not found in a cut-off list.

Two confirm messages on the mod page now say what happens to duels. Removing a viewer says their open duels are cancelled without scoring, and deleting a custom pet says fighters lose it even in the middle of a duel.

- `src/admin/arena.ts`, `src/admin/characters.ts`: confirm text only.

Deploys, rollbacks, saved code and restores on the owner page now need **Sign in again** from the last 10 minutes, where Twitch is told to ask for approval. An ordinary sign-in no longer counts for these.

`scripts/imac-test.sh` refuses a branch name with characters other than letters, digits, `.`, `_`, `/` and `-`. The name goes to the iMac's shell, where one like `x$(command)` ran as a command.

- `scripts/imac-test.sh`: checks the name before it makes or sends anything.
- `tests/imac-test-branch.test.ts`: hostile names send nothing; ordinary names still go through.

Sign-in now uses a cookie with the `__Host-` prefix, like the session cookie. A sign-in that was already under way when this ships gets the "Restart sign-in" message; starting it again fixes it.

- `server/auth.ts`: `OAUTH_COOKIE` (`__Host-mini_oauth`) replaces `mini_oauth` for the sign-in state; the callback reads only the new name.
- `docs/CONTRACTS.md`: §2 names the new cookie.

A second restore of a channel is refused with 409 `restore_running` while one is still running, so the saved undo point always belongs to the restore the room applied. The lock expires after two minutes. When three or more channel changes overlap, the next read of the channel list compares it with the saved records again instead of waiting up to an hour.

The owner's Twitch login can end up on another account. When `OWNER_TWITCH_ID` is set and the owner's login now belongs to a different Twitch account, sign-in no longer fails for everyone. Viewers, mods and new streamers still sign in, the stored owner record is left as it was, and the new holder of the old login gets no owner powers. Connecting an account that needs the owner still refuses with an owner configuration error.

- `server/auth.ts`: the Twitch callback skips writing the `owner:` record on a mismatch and logs one warning line.

A login's rank history shows the account that holds it now.

- `/api/dev/ranks?user=<login>` no longer mixes in rows from an earlier account that used the same login.
  Looking up by user id is unchanged.

A rollback now checks that its target version has both Worker secrets before it moves traffic, the same check a deploy makes. A target missing `AUTH_SECRET` or `INTERNAL_SECRET` is refused, the missing names are printed, and traffic stays where it was.

- `scripts/deploy.ts rollout rollback`: refuses a target missing a secret, before the split.
- `scripts/release.ts` (the release job's rollback): reads the target first; if that read fails it warns and rolls back as before.

Page links built from server answers are only shown as links when they are web addresses.

- `src/safe-href.ts`: `webHref` allows https, and plain http only on the page's own origin; anything else (javascript:, data:, vbscript:, empty or non-text values) shows as text.
- `src/dev.ts`: the runs table and the open-pull-request message use `webLink`.
- `src/admin/channel.ts`: the channel point rewards sign-in button is hidden when the server's address is not a web address.

A broadcaster's renewed Twitch token is now saved before it is checked. When Twitch failed that check, the renewed token was dropped; if Twitch had also retired the old refresh token, mod sign-ins and channel points stopped until the broadcaster connected again.

- `server/auth.ts`: `renew` saves the token itself, so `validate` keeps it as `helix` already did.
- `tests/token-renew.test.ts`: a failed or dropped check after a renewal keeps the new token.

## 0.35.13 - 2026-12-26

The browser tests on cloud boxes run in Blood Browser instead of Chromium. A box that does not pass there runs again in
Chromium, and that result counts. `TEST_BROWSER=chromium` or `TEST_BROWSER=blood` runs only that browser.

- `scripts/box-browser.sh`, `scripts/box-chrome.sh`: set up and start the browser on a box, each download checked against a
  fixed sum. Both browsers draw 3D with Mesa's software driver, which is faster than SwiftShader.
- `tests/browser-match.ts`: plays one 3D scene in both browsers and compares every graphics call and the pictures.
- `tests/ui.ts`: each page that runs at the same time gets its own browser on a box, so two run at once there; the check-in
  test keeps its test mode across a refresh; the disposal test counts again when the bloom pass is dropped mid-count.

The leaderboard and character list answer from memory until something changes, and a channel that wakes up reads less of its database. Any save, duel result or approved sprite still shows on the next read.

The staging check restores a test channel to a minute earlier and compares its leaderboard and character list.

- `site.config.js`: `restoreTestChannel` names the only channel the test site's dev token may restore
  (`server/developer.ts`). Production has no dev token.
- `tests/staging-check.ts`: the check, left out with `--no-restore`.

A channel that wakes up now answers the leaderboard, the character list and the sprite list from saved rows in its own storage, so a quiet channel reads far fewer rows when it wakes. Every change that affects an answer clears its saved copy in the same write, so the answer never goes stale, and a restore starts with none. Saved answers are checked against their query before use and are rebuilt from the database when they do not match.

## 0.35.12 - 2026-12-26

One account can't use more than 6 AI redraws a day across all channels. Before, each channel allowed 3 per viewer, so one
account could drain the shared site cap of 250 a day.

- `server/ratelimit.ts`: `AI_ACCOUNT_PER_DAY` (6) and `accountAiLimit`; `siteAiLimit` and the new one share `aiDailyLimit`, which fails closed (503 `ai_unavailable`).
- `server/sprites.ts`: `redraw` counts the account after the room's take and before the site; a refusal at either gives the room's take back. The account's count stays when the site refuses, because both restart at 00:00 UTC.
- `src/sprite-maker.ts`: the `ai_account_limit` reason shows its text.
- `docs/CONTRACTS.md`: the redraw errors, the counters and the ratelimit module.
- Tests: `tests/worker.test.ts`.

Fixes channel records going missing once more than 500 were stored. The channel cap count, the channel lookup for chat, backups and the owner's channel list could skip real channels past the 500th record.

Sign-ups that need the owner's review are capped at about 500 waiting at once, and one that isn't approved within 30 days is dropped, so its streamer can sign up again. While about 500 wait, a new sign-up that needs review is refused with "PixFray is full right now". Sign-ups already waiting, and sign-ups that need no review, are unaffected.

- `server/auth.ts`: `AuthStore.list` returns every live `channel:` row; the 500-row cut is gone.
- `server/channels.ts`: `MAX_WAITING = 500`, `REVIEW_MS` (30 days); a new failing sign-up is refused `full` when about that many wait (sign-ups finishing at the same moment can pass it).
- `docs/CONTRACTS.md`: the cap and the waiting limit.

Chat and Channel Points events from an account other than the one a channel is set up with are dropped.

After a Twitch login moves to another account, that account's events could land in the old channel's room. Each event's
`broadcaster_user_id` is now compared with the channel's known id (the built-in id, or the `id` on its signed-up record)
before it reaches a room. A mismatch answers 204 and is logged once per channel per isolate. A channel with no known id
routes as before, and a renamed streamer who signed in again keeps working.

- `server/eventsub.ts`: `fromOtherAccount` runs before the chat and redemption routing.
- `server/channels.ts`: `channelOwnerId` reads the same cached record as `channelState`, so the check adds no store read.
- `server/worker.ts`: wires `channelOwnerId` into the EventSub deps.

The character list that the overlay and the fighter page re-read after a new sprite is approved now comes from a copy
that is less than a second old when one is there, so repeated re-reads no longer make the server read its sprite
table every time. A new sprite can take about one second longer to show on stream after it is approved.

Mods get a clear answer when a name matches two viewers.

- `!charac approve|reject|remove @name` changes nothing when two viewer accounts share that login, and says so in chat.
  Use the mod page's Characters tab to pick one.

A `!give` that was waiting on Twitch's live check now stops with the gifts-off reply if a mod turns `giveEnabled` off during that wait. The switch was read only before the wait, so the dollars still moved.

- `server/room-economy.ts`: `give` reads `giveEnabled` again inside the transaction and returns `give_off`.
- `tests/channel-chat.test.ts`: a give that is still waiting stops when gifts go off, and keeps paying while they stay on or go off and back on.
- `docs/CONTRACTS.md`: the `!pay` refusal order says the switch is checked again after the live check.

A moderator check is now kept for a minute from when Twitch was asked, not from when its answer arrived. A slow answer is kept for less time, and an answer older than a minute is used for that one check and not saved, so a demoted moderator loses the role within a minute of the question.

- `server/access.ts`: `access` reads the time before the Twitch request and saves the verdict until a minute after it.
- `tests/worker-fakes.ts`: `memoryAuth` treats a row past its expiry as missing, like the real AuthStore.
- `tests/mod-check-age.test.ts`: the minute from the question, slow and fast answers, two checks at once, a demotion during a slow check, and a Twitch failure.
- `docs/CONTRACTS.md`: the `server/access.ts` row says where the minute starts.

A channel that is turned off while PixFray's bot is joining its chat during sign-in no longer stays connected. Sign-in checks the channel again after the join: if it is now paused or removed, chat is disconnected and sign-in reports the bot as not joined. If that second check can't be read, the join is kept and one warning is logged.

- `server/sign-in-chat.ts`: `join()` re-reads the channel record after a successful connect (`stillOn`) and disconnects through a new `disconnect` hook.
- `server/worker.ts`: wires `disconnect` to the `disconnectChat` chat action, the same one the admin Disconnect button uses.
- `tests/sign-in-chat.test.ts`: tests for off before, during and after the connect, off then on again during the connect, a removed channel, an unreadable re-check, and a normal sign-in's store reads.
- `docs/CONTRACTS.md`: the `/auth/login?channel=x&connect=bot` row describes the re-check.

Twitch rate limits are now respected. When Twitch says the app's request budget is spent, bot replies stop retrying, and moderator checks wait for the reset time.

- `server/eventsub.ts`: a bot chat reply still retries a 429 twice, but stops at once when Twitch says the app's budget is spent (`Ratelimit-Remaining: 0`) and the reset is more than 2 seconds away.
- `server/access.ts`: after a 429 on a moderator lookup, the isolate makes no new lookups for that channel until the reset (60 seconds at most, 5 seconds with no header). Cached answers and the owner and broadcaster checks are unchanged.
- `server/twitch-limit.ts`: reads the `Ratelimit-Reset` header into a wait time.

## 0.35.11 - 2026-12-26

Chat commands have a limit per chatter and per channel, and `!` lines that are no PixFray command are no longer recorded.

A full room no longer lets one network push out another's sockets, and a crowded network no longer loops its own tabs out of the room. A streamer's protected overlay sockets are still never dropped.

- `server/channel.ts` and `server/room-shared.ts`: when a room holds 200 open sockets (a closing one does not count), a joiner that is not a protected overlay is refused with 503 unless it can displace a socket. A `role=overlay` joiner first replaces an ordinary socket of its own network that did not ask for `role=overlay`. Otherwise a joiner whose network would hold more than 4 unprotected sockets is refused when no other network has more than it would hold; anything else closes the oldest unprotected socket of the busiest network (`joinerSpare`, `spareSocket`). Rejoining settles while some network has more than 4 sockets; in a full room of only small networks (4 or fewer) each join still replaces someone.
- A protected overlay always gets in. It closes the oldest ordinary tab of its own network, then its own network's unprotected overlay sockets; only when its network has neither does it close another network's tab (the usual pick).
- `docs/CONTRACTS.md`: the `/api/live` row describes the new rule.

## 0.35.10 - 2026-12-26

Pages open faster on a second visit: the shared design sheet now comes from the browser's cache instead of being checked with the server each time.

The browser and staging tests drop checks that could never fail or that another test already covers, and fixed waits became waits for the real event.

- `tests/smoke.ts`: no longer opens a real Twitch chat connection. It checks the socket address, the chat handshake and that the page's security policy lets the socket open, with Twitch blocked.
- `tests/e2e-local.ts`: waits for the first snapshot, drawn frames and an idle network instead of fixed times, and the duel uses shorter cooldowns. The rematch, busy player and repeat strike refusals are covered by `tests/game.test.ts`.
- `tests/staging-check.ts`: asks the bot for `!wallet` only. The other bot replies are covered by the unit tests.
- `tests/upload-workerd.ts`: one repeated profile save is gone.

An evicted viewer no longer returns in about half a second and pushes out another viewer. When the room is full (close code 1013), the page waits 30 to 60 s before reconnecting, doubling that wait on each repeat up to 150 s. The wait is reset once a connection has stayed open for 60 s. Ordinary drops still reconnect at once, and the watchdog does not cut a room-full wait short.

- `src/served/room-full.ts`: the room-full close code, the 60 s reset, and the wait rule.
- `src/served/arena-client.ts`: the room-full wait in the reconnect path, and the reset on a long-open socket.
- `src/admin/state.ts`: the same wait for the mod page's live connection, and turning PixFray back on during a wait drops the pending retry.
- `tests/arena-client.test.ts`: waits for repeated 1013 closes, the streak reset, the watchdog, and the 1006 path.
- `tests/picks.test.ts`: the mod page's waits, and one connection at a time.
- `docs/CONTRACTS.md`: the `/api/live` row states the client wait.

The page tests use about a third of the CPU on a cloud box. A box has no GPU, so Chrome drew every 3D frame on the CPU.

- `tests/light-chrome.ts`: `launchLight()` runs animation frames at 20 a second and draws a looping 3D picture once every
  5 seconds, plus the frame it stops on. Only where WebGL is drawn on the CPU; a Mac or Windows run is unchanged.
- `tests/light-chrome-last-frame.test.ts` checks that a stopped or cleared 3D picture is always drawn again.
- `tests/ui.ts`, `tests/arena-browser.ts` and `tests/dev-ui.ts` use it, with every assertion kept.
- `tests/arena-browser.ts` closes its two demo pages when their checks are done; they used to keep drawing.
- Measured on boxes. All 108 page tests over 7 boxes, 3 runs before and 3 after: from 158-161 s to 84-91 s, and from
  4525-4737 to 1580-1592 CPU seconds. `arena-browser`, 3 runs before and 6 after: from 163-166 to 60-68 Chrome CPU
  seconds, and from 1166-1196 to 806-1113 MB at peak. `dev-ui`, 3 runs before and 3 after: from 37-38 to about 29
  Chrome CPU seconds.

The stream overlay asks the server for saved fighters far less often while its live connection is up: only for viewers whose fighter it doesn't have or that may be out of date, plus one check of everyone on stage every 15 minutes. When it reconnects after a drop, it checks everyone on stage right away. Deleting a custom pet now takes it off the viewers wearing it on stream straight away.

The overlay looks up the running duels once per frame instead of once per fighter, so a crowded stage with many duels at once takes less script time and makes about half the garbage. The picture is unchanged.

- `src/served/overlay-draw.ts`: builds the open duels, the fighters by user id and the duel of each fighter once per frame, passes them to `moveFighter`, and reads the bar room once after the move loop; `drawHealthBar` takes the bar width.
- `src/served/overlay-move.ts`: `duelZones` and `moveFighter` take the frame's duels and fighters instead of searching the stage for each fighter; a duelist whose opponent is on stage skips the ground check.
- `src/served/overlay-duels.ts`: `barWidthOf` takes the room from a new `barRoom()`, which reads the meeting points once per frame.

Unused code was removed from the mod, fighter and sign-up pages with no change in behaviour.

- `src/dashboard.ts`, `src/dashboard/`: an event nothing listened to, a stored leaderboard copy nothing read, and checks for states that can't happen removed.
- `src/admin.ts`, `src/admin/`: an unused export and checks for missing fields the reply parser already requires removed.
- `src/setup.ts`, `src/start.ts`: fallbacks for page parts that are always there removed.
- Comments that named the wrong server file corrected.

The overlay no longer keeps a recolored copy of every chatter it has drawn since it loaded. A copy goes once its sprite
has not been drawn for 30 seconds, so memory follows who is on stage, not how long the stream has run.

- `src/served/recolor-cache.ts`: `recoloredFrame` (moved from `cosmetics.ts`) notes when each copy was last drawn, and
  `sweepRecolored` drops the idle ones, at most every 5 s.
- `src/served/overlay-draw.ts`: the draw loop sweeps after drawing, and its idle check sweeps an empty stage.

## 0.35.9 - 2026-12-26

The first moderator check of a channel asks Twitch with two outside calls waited for in sequence, not four, and the bare `/admin/` page makes one AuthStore call, not two or three. The Twitch check, the 60-second verdict and every refusal are the same.

- `server/access.ts`: `access()` and `verdict` moved here from `server/auth.ts`, with two changes. The broadcaster record comes from the bundled read. The write of the verdict starts at the same place and is handed to `waitUntil` when the Worker gives one, so the answer does not wait for it; a failed write is reported like any Worker error, and the person still gets the answer.
- `server/auth.ts`: re-exports `access` from `server/access.ts`, exports `answer`, and drops the unused `parseModerators` import.
- `server/request-auth.ts`: `signedInRecords` reads `broadcaster:<channel>` only when no verdict is kept, the person is not the site owner and the channel is not their own (built-in channels included); `""` is the signed-in account's own channel.
- `server/own-admin.ts`: the bare `/admin/` redirect reads the signed-in account once and passes that read on.
- `server/worker.ts`: the channel route passes its read and the `waitUntil` hand-over to `access()`.

Per first `/api/access` check: 3 AuthStore calls and 4 waits in sequence before, 2 and 2 after. Bare `/admin/`: 2 AuthStore calls before (3 on a cold isolate), 1 after.

A signed-in public read of a channel that is on no longer looks the signed-in person up: the answer is the same for everyone, so the Worker asks AuthStore for nothing. A paused channel still checks who asks, and the owner's answer on a channel that is on is stored in the colo's cache like anyone's.

- `server/request-auth.ts`: `isPublicRead` decides which GETs are public (state, live, looks, catalog, pets, the public leaderboard, the shop list, one picture).
- `server/worker.ts`: `handle()` answers `/api/devtools/`, `/api/channels` and `/api/picker` before the session is read, and skips the session for a public read of a channel that is on. `ownAdmin` moved to `server/own-admin.ts`.
- `server/edge-cache.ts`: `pictureCached` takes `share` (false for the dev token and while the site owner has the channel off) instead of `owner` and `dev`.
- `server/own-admin.ts`: `ownAdmin`, moved from `server/worker.ts`; it now reads through one `requestReads` call.
- `server/auth.ts`: a comment names the new file.

Per signed-in public read: 1 AuthStore request before, 0 after when the channel state is kept. The fighter page's 8 requests become 3. A paused channel on a cold isolate makes one more request.

A plain sign-in waits for four outside steps after Twitch sends the person back, not six. The owner lookup is sent with the identity checks, and the sign-out generation is read beside the owner write. The checks run in the same order and refuse the same way.

- `server/auth.ts`: the owner lookup joins the identity and validation calls; `signOutGen` reads `sessgen:<id>` for a plain sign-in and `startSession` takes that read as an optional fourth argument.

Per plain sign-in: waits in a row 6 before, 4 after; Twitch rounds 3 before, 2 after. The number of calls is the same. A refused identity now also costs one owner lookup.

The timing tests of the staging check no longer fail when the machine is busy.

- `tests/staging-check-speed.test.ts`: the full run is held to the edge's own limit of 20 requests in 10 s, not to the pacer's 18, because a busy machine can deliver two windows' sends together. The pacer's 18 is still tested on a fake clock in `tests/site-check.test.ts`. The `--wait` case runs on a 2x clock, not 5x.

## 0.35.8 - 2026-12-26

A built-in channel's sign-up now checks the Twitch id, not only the name. If a built-in streamer renamed and someone else
took the old name, that person's sign-up replaced the channel's stored Twitch token, so their own moderators could run
the channel and the real ones lost access.

- `server/channels.ts`: `signUp` answers `taken` for a built-in channel unless the account has its `builtinChannelIds` id,
  as it already did for signed-up channels.
- `tests/built-in-sign-up.test.ts`: the newcomer is refused and nothing stored changes; the real streamer still signs up.

Turning a channel off or on now keeps the right result when two changes arrive together: the site owner's change always
saves, and a streamer's change is checked again if the channel changed in between.

- `server/auth.ts`: `AuthStore.write` takes the value the caller read and answers 409 when it is no longer the live one.
- `server/channels.ts`: `setPaused` (streamer) and `signUp` save that way; three tries, then 409 `changed`.
- `tests/channel-switch.test.ts`: overlapping changes by the owner, the streamer and a second sign-up.

`!charac approve @name` approves only a picture a mod has opened on the mod page's Characters tab. If the viewer
replaced it since, chat asks the mod to open the new one first. Reject, remove and the mod page work as before.

- `server/sprites.ts`: `viewer_sprites.seen`, set when a mod loads the picture by id; `reviewSprite` takes `seenOnly`.
- `server/room-bot.ts`: `!charac` passes it and answers with where to look.
- `tests/charac-swap.test.ts`: a swap, a delete and resend, the list and own preview, reject and the page's approve.

## 0.35.7 - 2026-12-26

The overlay's browser test catches six faults it used to miss, and finishes in about 24 seconds instead of 39. Checks that could never fail or only repeated another test are gone.

- `tests/arena-browser.ts`: now fails when chat replaces a ranked player's name or color, when a ranked player's chat look is saved in the browser, when the channel's fighter limit is ignored, and when `fx=off` still draws sparks, glows or the knockout push-in. The two demo pages and the looks page run beside the others, and one page checks a good, a missing and a wrong-size walk sheet, in a duel and strolling, instead of four.
- `tests/arena-browser.ts`: no longer repeats the older-snapshot check (`tests/arena-state-once.test.ts` has it), the winner-banner check on the demo page, a fighter-limit number that the narrow-stage check covers, or a stale-build flag that can't turn on in this test.
- `tests/rollout.test.ts`: one helper for the second-read cases, without the repeats. The check that `scripts/release.ts` passes the shared planners on is left to `tests/dev-release.test.ts`.
- `tests/staging-overlay.ts`: Twitch sockets are recorded once, by the route that blocks them.

A page that is refreshed too quickly now loads by itself. The site blocks a network for 10 seconds after 20 requests in 10 seconds, and the pages gave up after 8, so the fighter page told signed-in viewers that sign-in was unavailable. Pages now wait until the block ends and ask again. The page no longer shows that message while it is still loading. If the wait still fails, the fighter page says to wait 10 seconds and reload. The limit itself is unchanged, and saves are never sent twice.

The production smoke test runs its checks side by side and prints them in a fixed order, and it waits for a new
changelog page instead of failing at once.

- `scripts/lib/site-check.ts`: new. Ordered printing, the edge request pacer, the build wait and the seconds flag.
- `scripts/lib/prod-check.ts`: `--wait` and `--page-wait` flags; `readOnlyGet` takes a pace function.
- `tests/prod-check.ts`: checks run together, `--wait` runs first and the changelog page is re-read for up to 180 s.
- `tests/site-check.test.ts`: new, covers the helpers with a fake clock.
- `tests/fast-clock.ts`: new, runs a check script and the fake site on a faster clock in the tests.
- `tests/site-check-wait.test.ts`: new, covers a page that stays wrong, wrong health, a page with no version and a wait that runs out.
- `tests/prod-check.ts`, `tests/staging-check.ts`: each waiting read opens a new connection, because Node on a Mac stalls about 2 s on a reused idle plain http one.
- `docs/LIVE_FIX.md`: the new flags and the timing of the checks.
- `docs/CONTRACTS.md`: the new flags in the test:prod list and bullet.

- `scripts/lib/site-check.ts`: `orderedChecks` takes an optional skip test, so a SKIP line can be printed.
- `scripts/lib/staging-check.ts`: `--wait [seconds]` and `--expect-commit <sha>` flags.
- `tests/staging-check.ts`: read-only checks run together in a fixed print order, paced to 18 counted requests per 10.5 s, the fixed 1.5 s wait is gone, the socket close waits 500 ms, and `--wait` waits for the build first.
- `tests/site-check.test.ts`: `parseFlags` cases for `--wait` and `--expect-commit`.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the new flags and the timing.
- Before (box, from evidence): full staging about 21.2 s, 32 counted requests, 1 blocked; `--no-chat` about 4.7 s; prod about 1.1 s.
- After (box, two runs each): full about 12.8 s, 31 counted, 0 blocked, peak 18 in 10 s; --no-chat about 0.8 s; prod about 0.3 s; old-page 20 s case exits 0 after about 21.9 s.

## 0.35.6 - 2026-12-26

Removes two test score listings that no test, script or doc reads.

- `tests/fixtures/rig/app-scores.json`, `tests/fixtures/rig/tap-scores.json`: deleted (34,330 bytes). They were one-off outputs of `scripts/rig-score.ts`; the rig pictures, masks, `expect.json` and `scores.json` stay.

On the character upload page, an earlier picture that finishes loading late no longer replaces the one picked last.

- `src/served/upload.ts`: each file input counts its picks and drops a read that a newer pick has replaced. Before, a
  slow older picture was stored last and Save sent it.
- `tests/encode-failures.ts`: two cases hold back the first picture, one per artwork mode.

## 0.35.5 - 2026-12-26

Repeat visits reuse the page font, home stills and scene pictures for a day instead of asking about each one again.
The files keep their names, so tests/cache-fixed-names.test.ts pins their bytes.

- `public/_headers`: a day plus a week of `stale-while-revalidate` for `/assets/fonts/*`, `/assets/home/*` and `/assets/scene/*`.

Makes the browser tests faster on a box by running independent parts side by side and waiting for the real condition instead of a fixed time.

- `tests/chrome.ts`: closing Chrome no longer waits for an answer a finished Chrome never sent (it ends when Chrome exits).
- `tests/smoke.ts`: 33.1 s before, 8.1 s median after on a box (5 runs, all exit 0); the home page, demo, chat and live parts run side by side in two Chromes.
- `tests/dev-ui.ts`: 14.0 s before, 6.4 s median after on a box (5 runs, all exit 0); the signed-out, not-configured, sign-up and configured pages run side by side in three Chromes.
- `tests/shaders.ts`: 11.6 s before, 5.02 s median after on a box (5 runs, all exit 0); four Chromes start while the page builds, and the 11 checks run on those pages at once.
- `tests/twitch-loop.ts`: 9.1 s before, 5.58 s median after on a box (5 runs, all exit 0). This is 1.6x, so it did not reach 2x. The fake clock moves the admin page's 3-second re-read, and sign-in waits for the refused redirect instead of a page load.
- `tests/overlay-gpu-restart.ts`: 2.9 s before, 2.06 s median after on a box (5 runs, all exit 0). This is 1.4x, so it did not reach 2x. The wait for the redraw is now the real condition (five pictures drawn again) instead of a fixed 1.5 s.

## 0.35.4 - 2026-12-26

Making a sprite from a picture is about twice as fast the first time and three times as fast after that, with the same result to the pixel.

- `src/gridcut.ts`: a max flow on the pixel grid that keeps its search trees between pushes and its flow between rounds, in place of an edge list built anew each round. In Node the graph cut takes 12 ms on average, 87 ms before (first call: 24 ms, 99 ms before).
- `src/autosprite.ts`: a heap that moves each entry once instead of swapping for the distance from the border, tables for the color math, and pictures with no clear subject skip the cut. Whole sprite, first picture: median 106 ms, 219 ms before (slowest 127 ms, 346 ms before). Later pictures: median 56 ms, 170 ms before.
- `src/walk.ts`, `src/sprite-worker.ts`: the walk uses the art its sprite just made. Median 33 ms, 97 ms before.
- `tests/cutout-exact.test.ts`: stored results of the old version on the 26 pictures, with a tap, with the background kept, on parts of two pictures, and through the worker.

## 0.35.3 - 2026-12-26

Removes options and fields in the overlay code that nothing uses, and adds the first tests of the overlay's own Twitch chat reader. Viewers and streamers see no change.

- `src/served/chat.ts`: messages no longer carry `timestamp`, moderation events `duration`, or status events `channel` and `retryInMs`; no code read them. The three handlers are required, as its one caller passes them.
- `src/served/atlas.ts`: `planAtlas` loses its unused column option, and `uploadBody` requires the atlas its caller always sends.
- `src/served/overlay-loot.ts`: `lootDebug` loses its unused clock argument.
- `tests/served-chat.test.ts` (new): messages, moderation events, status events, reconnecting and PING.

## 0.35.2 - 2026-12-26

The home page arena draws its six fighters from their ready idle pictures (`public/assets/idle/<id>.png`, about 30 KB for all six) instead of six full sprite sheets (628 KB) and `characters.json`. On slow 4G the first 3D frame comes about twice as soon. The scene, the controls and the sound are the same. If `characters.json` fails to load, the arena still has its fighters.

- `src/intro/main.ts`: the fighters come from the idle pictures, which are asked for before the scene is built.
- `tests/intro-bench.ts` (new): the repeatable measurement of the intro, with four speed cases and a blocked-picture case.
- `tests/intro-load.ts` (new): checks what loads before the first 3D frame, and that the arena uploads the same geometry and makes the same draw calls.

Medians of 5 runs each with `node tests/intro-bench.ts`, both versions in turns on one box, before (commit f9d97fc) to after. Draw calls are counted, not drawn, because a box has no graphics card.

- slow 4G, 1440 px, 1x CPU: first 3D frame 6026 to 2931 ms, longest freeze 142 to 370 ms
- slow 4G, 390 px phone, 6x slower CPU: first 3D frame 6782 to 3413 ms, longest freeze 589 to 594 ms
- no network limit, 1440 px, 1x CPU: first 3D frame 1075 to 1057 ms, longest freeze 544 to 528 ms
- no network limit, 1440 px, 6x slower CPU: first 3D frame 1533 to 1526 ms, longest freeze 671 to 667 ms
- loaded before the first 3D frame at 1440 px: 1000 to 380 KB

One number gets worse: the longest freeze on slow 4G at 1x CPU, 142 to 370 ms. The suspected cause is the wait for shaders to compile, which the long download used to hide. It is shorter than the freeze on a fast network, and it happens behind the loader.

The home page no longer loads the sheets and `characters.json` ahead of the fighter page, so a visitor who goes on to that page downloads what it needs there.

## 0.35.1 - 2026-12-26

Makes the release tools answer faster and adds `rollout check --soak <seconds>`, so a soak no longer needs a hand-written sleep.

- `rollout status`: each `bunx cf` start reuses compiled code (`NODE_COMPILE_CACHE`, `scripts/lib/cf.ts`). Staging median of 5 runs with one live version: 5460 ms before, 4368 ms after. During a split the versions are also read at the same time; that part was not timed on staging.
- `rollout check`: the smoke tests and the error log query run at the same time, and its `cf` calls use the same compile cache. Staging median of 5 runs with one live version: 13627 ms before, 5316 ms after.
- `rollout check --soak <seconds>` (0 to 3600): waits until the newest deployment has served that long, and until each live version answers health with its commit (60 s limit per version). It exits 1 on that timeout or when the newest deployment changes during the wait.
- `rollout start`, `step` and `status` print one more hint line during a split: the `rollout check --soak <seconds>` command.
- `scripts/logs.ts`: `--limit` (up to 2000) is read in one call, `--errors` makes one query instead of two, and the `cf` call uses the same compile cache. Staging median of 5 runs: `--mode test` 3798 ms before, 1982 ms after; `--mode test --errors --hours 72` 6584 ms before, 2848 ms after; `--mode test --errors --hours 1` 3765 ms before, 1871 ms after.
- A log answer that is missing, unreadable or unfinished now exits 1. It never reads as no errors.

An OBS overlay whose scene is hidden no longer drops and reopens its connection every couple of minutes. After five minutes hidden, Chromium holds a page's timers back, some of them to once a minute, so the 20 s ping went out too late and the 45 s watchdog replaced a healthy socket. In a hidden Chrome page the old client reconnected 5 times in 20 minutes, the new one never.

- `src/served/arena-client.ts`: after 35 s of silence the watchdog sends its own ping, and replaces the socket only when nothing arrives in the next 10 s. A dead connection on a visible overlay is still replaced after 45 s; on a hidden one it can take up to about three minutes.

A viewer's sprite upload refused because the review list is full no longer deletes the viewer's earlier sprite. The queue is now checked before anything is written, so the refused send keeps a waiting or rejected sprite as it was.

- `server/sprites.ts`: the `POST /sprites` transaction checks the queue (other viewers' waiting sprites only) before it deletes the viewer's own waiting or rejected sprite.
- `tests/channel-shop.test.ts`: a refused send keeps a rejected sprite; a waiting sprite is replaced while the queue is full; a rejected sprite is replaced while the queue has room.
- `docs/CONTRACTS.md`: the `queue_full` rule for sprites.

The What's new page names the chat-first fighter page and Stream setup that shipped in 0.35.0 without an entry.

## 0.35.0 - 2026-12-26

The fighter page is built around a practice chat. Its line starts as `I fight as <picked fighter>`; **Send** saves the pick through the same profile form as before, and the bot answers a name that matches no fighter or more than one. A character rail under the 3D stage picks fighters too, and the page shows one preview beside the chat on desktop.

**Try one duel**, under the "On stream" preview, starts a practice duel: `!fight @trainingbot` against a rival with HP plates, no Elo and nothing sent to a channel. When the duel is won, **Send** gives way to a gold **Copy !fight and open chat**, which copies `!fight @` and opens the channel's Twitch popout chat in a new tab without sending anything; a plain **Fight again** replays it. **Back to my fighter** leaves practice and restores the form. After a fresh save with no record, **Next: try one duel** replaces the form row.

On desktop the **Wearing** list sits under the tabs. On phones, offers to use a fighter from another channel are one row in the chat panel, so **Send** stays on screen. A channel that was never set up shows no fighter stage.

- `src/dashboard/chat-line.ts`: parses the chat line (`I fight as` plus a fighter's id, label or unique prefix).
- `src/dashboard/fighter.ts`: the chat submit handler, and `pickCharacter` shared by the rail, the character grid and the chat.
- `src/dashboard/practice-view.ts`: the practice duel, the copy and open button, and Fight again.
- `src/dashboard/save.ts`: Send reads **Send** on the fighter page; a second save while one is in flight is ignored; the next-duel button after a fresh save.
- `src/dashboard/rail.ts`: the rail tiles, arrows and window around the picked fighter.
- `src/dashboard/fighter.css`: the desktop two-column layout; on phones the chat is fixed at the bottom and folds to a pinned status line past 40 px of scroll; on a phone held sideways it sits beside the fighter.
- `src/fighter3d.ts`: in a duel the two fighters face each other with the camera pulled back; a rival still walking off keeps its exit when a look is swapped in, so nothing leaks or flashes.
- `public/dashboard.css`: removed the rules for the old hero card, away bar and top-of-page state that nothing rendered.
- `tests/fighter-chat.test.ts`: the chat line cases.
- `tests/ui.ts`: rail, chat and grid picks agree on one save request; phone log; no overflow at 320 to 1440 px; the copy and Fight again flow; the stage is in view on Send at 1280x800 and at 390x844 scrolled down; 20 enter/leave cycles of a rival return the renderer's geometry and texture counts to their start values.

Stream setup now opens with a test chat and a sample stream, so streamers can try a duel before they go live.

- New: Stream setup has a sample stream picture and a test chat. "!fight @Mochi" plays one scripted duel in the picture, and nothing is posted to a real chat. Send waits until the picture says it is ready.
- New: The checklist shows the OBS connection status and the overlay tile before the picks, and Copy link comes first on touch screens.
- New: Changing a pick tells you what it did in the test chat.

## 0.34.10 - 2026-12-26

`bun run check:changed` is a quick check after an edit: about 2 s instead of 17 s for a page file, on the same machine.

- `scripts/check-changed.ts`: runs every `check:fast:run` step on the whole repo side by side, plus the unit tests the edited files can change. A config, a deleted or renamed file, no edit or no git runs `bun run check`.
- `scripts/lib/changed-tests.ts`: picks the tests by import graph. A test that opens files runs every time unless its entry in `OPENS`, guarded by a hash, lists what it opens.
- `docs/DEVELOPMENT.md`: when to use the quick check and when the full one.

`bun run check`, `bun run check:box` and `bun run ci:box` run their steps side by side. `bun run check` runs its steps at once
through scripts/check.ts and prints one line per step. `ci:box` splits the check over three boxes that run at the same time,
with the build, the audit and the secret scan beside them.

- scripts/check.ts (new): runs the check:fast steps and the unit tests in parallel. `--shard=i/n` runs one shard of the unit tests.
- package.json: `check` runs scripts/check.ts.
- scripts/lib/check-box.ts: the box command for each of the three parts, and the side-by-side shell lines. The box setup no longer runs `git add` and reuses a pinned Bun it already has. A failed part names its exit, or says it never finished.
- scripts/check-box.ts: starts the three boxes and the secret scan at once, stops if the files change before every box has them, and names the commit it started on.
- docs/DEVELOPMENT.md, docs/CONTRACTS.md: say the checks run side by side.
- tests/check-box-parts.test.ts (new): one failed part among side-by-side parts fails the run; a change while the boxes run stops it and names the commit it started on.
- tests/check-box.test.ts, tests/faster-box.test.ts: drop git's GIT_* variables first, so a run from a git hook cannot write into the real repo.

Times for `bun run ci:box` (wall clock, 3 runs each). Before is commit 2125f51, after is this change:

- before: 17.5 s, 17.6 s, 16.1 s
- after: 7.7 s, 7.1 s, 6.8 s

The median went from 17.5 s to 7.1 s, about 2.5x faster. The 2x goal was reached, the 4x aim was not. With PARTS 1 the median is 11.0 s, with PARTS 2 it is 9.1 s, and with PARTS 3 it is 7.1 s, so PARTS stays 3. From the start of the command to the first box's start line took 4.9 s, 1.6 s and 1.4 s in three runs (median 1.6 s). That covers box start, upload and our short setup, and it is the only part the box tool could speed up. The rest is our own checks: the slowest is the first box's share of the unit tests, 4.9 to 5.4 s.

`bun run test:all:box` runs the suite on 6 boxes at once, not 8. Only the job whose tests read the build output builds.

- scripts/test-all.ts: TestSpec has `noBuild`. e2e-local, smoke, dev-ui, arena-browser and encode-failures set it, since they need only `cf dev`. Named mode runs both `cf build` steps only when a named test has no `noBuild`. The header says so.
- scripts/lib/test-box.ts: the 6 jobs (e2e-local; dev-ui and arena-browser; encode-failures; smoke; build-versions, upload-workerd, overlay-gpu-restart and shaders; check). Each job deletes `.cloudflare/output` before it starts. The summary name column is wider.
- docs/DEVELOPMENT.md: the `test:all:box` paragraph says 6 jobs and which job builds, and the names list has `encode-failures`.

Times for `bun run test:all:box` (wall clock, 3 runs each). Before is commit 2125f51, after is this change:

- before: 93 s, 88 s, 88 s
- after: 87 s, 85 s, 83 s

After, run 2 per job: check 14 s, build job 30 s, smoke 40 s, dev-ui and arena-browser 65 s, encode-failures 66 s, e2e-local 84 s.

The run now waits for e2e-local. e2e-local waits for real duel cooldowns and a 10 s inactivity cancel, then takes its page pictures, so the run is as slow as that test. Box start and upload belong to the box tool, and only that tool can make them faster; for ci:box they took 1.4 to 4.9 s with our setup, and they were not timed apart for this suite. The 2x goal was not reached (about 1.05x). Only splitting e2e-local can cut the wall time further.

Follow-ups, not done here: after PR #239 lands, split e2e-local into its game part (about 52 s) and its page pictures, which need the duel's saved result because the leaderboard must show alice_e2e. Also run tests/encode-failures.ts with reduced motion, measured at 56 s before and 28 s after.

The picture tools use far less CPU, with byte-identical results. Building the idle pictures takes 0.6 CPU seconds instead of 2.5, the two tests that decode every sprite sheet take 0.7 instead of 4.1 together, and the cutout contact sheet no longer cuts each picture twice (4.6 CPU seconds instead of 8.3). `bun run build` peaks at about 510 MB instead of 850 and takes 1.8 CPU seconds instead of 2.2, with the same output.

- `scripts/lib/png-io.ts`: one unfilter loop per PNG filter, a `decodeCrop(buf, rect)` that equals `crop(decodePng(buf), rect)`, `zlib.crc32` for chunk checksums, a sized inflate buffer, and typed-array resize weights.
- `scripts/build-idle.ts`: the idle picture decodes only its frame with `png.decodeCrop`.
- `scripts/lib/thumb-hash.ts`: `idleHash` decodes only its frame with `decodeCrop`.
- `scripts/lib/cutout-score.ts`: `loadSet` takes a `keep(index)` filter, so a thread decodes only the pictures it scores.
- `scripts/lib/cutout-threads.ts`: each thread loads its own share with `loadSet(undefined, (i) => i % THREADS === share)`.
- `scripts/sprite-score.ts`: the masks are kept while scoring, and the contact sheet draws `masks[i]` instead of cutting each picture again.
- `package.json`: `build` limits the bundler's threads and reuses Node's compile cache; `test:twitch-loop` builds through it.

A palette picture with a broken index outside the cropped frame no longer stops the crop; `tests/idle-pictures.test.ts` still decodes every sheet in full.

`promote` takes only pull requests whose head branch is in this repository. The check compares numeric repository ids, not names, so a repository that was renamed or moved still passes while `GITHUB_REPO` holds its old name. A pull request from a fork, or one whose head or base repository is missing, is refused with 400 `invalid_pull_request` before anything is merged or deployed, including an already-merged one.

- `server/developer.ts`: the repository id check in `promote`, before the base and branch checks.
- `server/parse.ts`: reads `head.repo` and `base.repo` on a pull request answer as `{ id }`. A null or missing one is accepted so `promote` can refuse it; a malformed one is a `github_error`.
- `tests/dev-api.test.ts`: fork, same name with a different id, deleted fork, missing or null base repository, missing and malformed head repository, already-merged fork, and a transferred repository whose `GITHUB_REPO` holds the old name.
- `tests/parse.test.ts`: the accepted and refused `head.repo` and `base.repo` shapes.
- `docs/LIVE_FIX.md`, `docs/CONTRACTS.md`: the rule and the `invalid_pull_request` error.

Restoring a channel's data (the POST to `/api/dev/restore`, and its undo) now needs the owner's Twitch sign-in from the last 10 minutes, the same as saving code and deploys. Reading the restore page still works with an older sign-in.

- `server/developer.ts`: a `restore` write needs the fresh sign-in too; GET stays open.
- `tests/dev-api.test.ts`: a stale or old session gets 403 `fresh_login_required` on POST, and nothing is armed or changed.
- `docs/CONTRACTS.md`, `docs/LIVE_FIX.md`, `docs/DEVTOOLS.md`: the restore rows and the sign-in limits.

`bun run shots:box <path>...` takes full-page PNG screenshots of the local site on one cloud box, up to 8 at a time, with the network cut off on the box. The PNG files come back to a folder outside the repo, and the command prints their absolute paths. A failure exits non-zero and names the page and width. A box that cannot start prints `NO BOX`. Pictures use reduced motion and fresh seeded data.

- `scripts/shots-box.ts`: the command, the box side (`--on-box`) and the local checks of each picture.
- `scripts/lib/shots-box.ts`: argument parsing, the picture list, the box output protocol, the verdict and the remote command.
- `tests/shots-box.test.ts`: unit tests for the pure parts and fake-box runs.
- `package.json`: the `shots:box` script.
- `docs/DEVELOPMENT.md`: the command, for agents to use instead of local screenshots.

The commit and push hooks skip a check that already passed on exactly the same files, installed packages and tool versions, in any worktree of the clone. A full pass of a hook, `bun run check`, `bun run check:fast`, `bun run test:unit`, `bun run ci:box` or `bun run check:box` counts. Anything in doubt runs the check, and the secret scan always runs.

- `scripts/lib/pass-record.ts` (new): the key of the files, packages and tools, and one small record per pass in `pixfray-passes/` in the shared git folder. A record is written only when nothing changed during the run, and stops counting after 14 days.
- `scripts/passes.ts` (new): asks for the hooks, and runs a check and records a full pass.
- `.githooks/pre-commit`, `.githooks/pre-push`: ask first, after the secret scan, and say in one line when they skip.
- `scripts/check.ts`, `scripts/check-box.ts`: record a full pass; a sharded, failed or changed-during-the-run one records nothing.
- `package.json`: `check:fast` and `test:unit` go through `scripts/passes.ts`; `check:fast:run` holds the three fast steps.
- `tests/pass-record.test.ts` (new): runs the real hooks in a scratch clone.

One run each on the iMac Pro (36 threads, load average 11 to 28), wall time and CPU time (user and system together). Before is commit e987faf.

- commit, before: 4.1 s wall, 2.5 CPU seconds
- commit, same content already passed: 0.45 s wall, 0.47 CPU seconds
- commit, changed content: 5.3 s wall, 3.7 CPU seconds
- push, before: 18.0 s wall, 190 CPU seconds
- push, same content already passed: 0.57 s wall, 0.60 CPU seconds
- push, changed content that no box has passed: 26 to 28 s wall, 265 to 287 CPU seconds (two runs; without the new hook tests 20 to 22 s and 203 to 206). Run `bun run ci:box` first and the push costs 0.6 CPU seconds.

The home page test no longer fails now and then on a slow box. The "Type a message first." hint hides itself after 2.6 s, and the test read it after the click had returned, which can be later than that. The page now records at the submit whether the hint shows.

- `tests/ui.ts`: the empty-box check of the home page.

`bun run test:ui:box` runs all of `tests/ui.ts` on 7 cloud boxes in about 3 minutes, so it no longer holds this machine's browser turn. It compares the tests the boxes report with the full list and fails when one is missing, ran twice or was not reported. `bun run test:ui:box <line>` and `node tests/ui.ts <line>` run only the test at that source line, and a failing test prints that command.

The suite failed on a box because a box has no GPU and no mouse. With two pages at once the second click of a purchase came after the 6 s confirm window, so nothing was bought: boxes run one page at a time. One frame can take 2 s there, so three tests get a longer fake answer or a still 3D stage on Linux, and the tile test scrolls back to a tile that was never drawn.

- `scripts/ui-box.ts`: starts the boxes, prints the last lines of a failing shard, the summary and the rerun commands.
- `scripts/lib/ui-box.ts`: the shards, the line choice, the remote command, the coverage check and the summary text.
- `tests/ui.ts`: runs all tests, a shard (`UI_SHARD`) or lines (arguments, `UI_LINES`); the timing fixes for Linux.
- `tests/ui-box.test.ts`, `tests/ui-box-flow.test.ts`: tests of the pure parts and of the launcher with a fake box.
- `package.json`: the `test:ui:box` script.
- `AGENTS.md`, `DESIGN.md`, `docs/DEVELOPMENT.md`: the box command.

## 0.34.9 - 2026-12-25

A viewer's sprite status and an AI redraw read today's counts through an index, not the whole history (`server/sprites.ts`, `server/sprite-ai.ts`).

## 0.34.8 - 2026-12-25

Rooms do less work for the same answers, which leaves more of the free daily limits.

- `server/edge-cache.ts`, `server/worker.ts`: a public character picture is kept 60 seconds in the colo's cache, so repeat views don't wake the room. A removed picture can still be answered there for up to 60 seconds.
- `server/sentry.ts`: a counted chat line reads a fixed few rows, not one for every stream on record.

## 0.34.7 - 2026-12-25

Cuts three tests that repeated another test, and stops five slow tests from sitting through real waits or repeated runs. Little was left after the last two trims.

Measured on a box, before and after:

- Tests: 1037 before, 1034 after. All passed in five runs each, so no flaky test was seen.
- Unit time, median of five runs: 8.49 s before, 8.09 s after.
- `bun run check:box`, two runs each: 22.7 and 23.5 s before, 31.6 and 21.2 s after. The box's own start time varies more than the change saves.

Deleted, each with the break that shows another test catches it:

- `tests/overlay-motion.test.ts` "the same input gives the same pose". With `Math.random() * 0.01` added to the strike's `scaleY`, "a started hit or strike is the same pose with or without walk frames" fails. With it added to every pose, seven tests fail.
- `tests/idle-pictures.test.ts` "every built-in character has an idle picture". With `idle/adventurer.png` missing, "each idle picture is the idle still's pixels from its sheet" fails. The catalog length check moved into that test, and it fails when a character's url points elsewhere.
- `tests/offline-timers.test.ts` "offline: a 24-hour offline stretch wakes the room about once an hour". Its limit of 28 wakes moved into "offline: wakes and row writes stay near a control room with the timers off", which ran the same day. With `CHAT_CHECK_MS` at 30 minutes, that test and "a parked room keeps its parked timers over a restart and starts them when the stream is live" fail.

Faster, with the same checks:

- `tests/offline-timers.test.ts` failing live lookup: 3.40 s to 0.05 s. The retry wait is skipped, because the room runs on the mock clock.
- `tests/channel-loot.test.ts` lines a second apart: 1.13 s to 0.04 s. It checks that the room asks for a wait of at least a second and sends nothing until that wait ends. It fails when `LOOT_LINE_GAP_MS` is 100, and when the room does not await the wait.
- `tests/sentry.test.ts` after Twitch fails: 1.01 s to 0.24 s, with `shortWaits()` as in the other room tests.
- `tests/arena-state-once.test.ts` close and reopen: 0.82 s to under 0.01 s, on a mock clock.
- `tests/crowd.test.ts` quiet stage: 1.00 s to under 0.01 s. It reuses the runs the test before it already made.

Left as it is, on purpose: the picture decoding tests, which are real work, and the shortened retry waits in `tests/channel-bot.test.ts` and `tests/channel-chat.test.ts`, which keep the order in which timers fire.

The dev server works in a fresh clone or worktree: without a `.dev.vars`, `/api/health` answered 503 until someone made one by hand.

- `scripts/lib/dev-vars.ts`, `vite.config.ts`: starting the dev server writes `.dev.vars` with random throwaway values when there is none. An existing file is never changed; builds and previews write nothing.
- `AGENTS.md`, `README.md`, `docs/DEVELOPMENT.md`: the hand-made step is gone.

Three browser-side encode paths now recover. An older character repack no longer overwrites a newer atlas, and a failed atlas encode shows "Could not pack the pictures. Try fewer or smaller frames." instead of leaving Save disabled with no message. In the sprite maker, a failed encode in Send or AI redraw resets its busy flag and shows an error, so the next click works. The success paths are unchanged.

- `src/served/upload.ts`: each repack gets a run number, and only the newest run applies its atlas or reports its encode failure.
- `src/sprite-maker.ts`: Send and AI redraw catch an encode or request failure, reset `sending` or `redrawing`, and show an error.
- `tests/encode-failures.ts`: headless Chrome cases for the overlapping repack, the null `toBlob`, and the failed encode in Send and AI redraw.
- `tsconfig.node.json`, `tsconfig.node-all.json`: type-check `tests/encode-failures.ts` with DOM and Workers types, since it imports the CSP helper.
- `scripts/test-all.ts`: runs `encode-failures` with the server.
- `scripts/lib/test-box.ts`: adds `encode-failures` to the shaders job.
- `tests/test-box.test.ts`: lists `encode-failures` as a passing job.

Two command line tools answer faster. Output and exit codes are the same.

- `scripts/ops.ts`: Playwright loads only when `postdeploy` opens the browser, so help takes 57 ms, down from 359 ms.
- `scripts/devtools.ts`: `clean` removes the four viewer sprites together, then the bots together: 272 ms, down from 588 ms, against a local fake site that answers in 50 ms.
- `tests/tool-speed.test.ts`: runs both tools against fakes and checks what they load, send and print.

Measured on the box, median of 8 runs.

Four small server fixes. A mod's $2,000 daily gift total now counts only the dollars the receiver's wallet takes, so a gift to a wallet near the $1,000,000 cap no longer uses up the mod's day. The PixFray bot's chat line is never cut between the two halves of an emoji. `/api/dev/code/rollback` looks up a string target only, so an array that reads as production is refused. `scripts/logs.ts` says plainly when the cf answer has no JSON instead of throwing a parse error.

- `server/room-economy.ts`: `giftDollars` records the credited dollars in `mod_gifts`.
- `server/eventsub.ts`: `botMessage` drops a lone high surrogate at the cut.
- `server/developer.ts`: `rollback` requires a string target.
- `scripts/logs.ts`: a cf answer with no JSON exits 1 with a message.
- `tests/channel.test.ts`, `tests/channel-bot.test.ts`, `tests/dev-api.test.ts`, `tests/deploy.test.ts`: one test each.
- `docs/CONTRACTS.md`: the `giftDollars` cap wording.

The mod page's refresh no longer reads the "mod access was connected once" marker from AuthStore every time. With a connected channel, 100 refreshes (5 minutes at one every 3 s) made 400 Durable Object requests and now make 301, counted in a unit test; at 1,200 refreshes an hour that is about 4,800 before and 3,612 after on one isolate. The marker is never deleted and only its existence is used; the token is still read on every refresh. Risk: low.

- `server/auth.ts`: `modsconnected:<login>` joins the records kept 5 minutes per isolate.
- `docs/CONTRACTS.md`: the marker and the per-isolate copies.
- `tests/fewer-trips.test.ts`: counts the reads of 20 refreshes.

An offline channel's room no longer wakes for its reminder or its automatic loot drop. While Twitch says the channel is offline and no OBS overlay is open, both timers are parked and the room does not wake for them. A chat command, an overlay connecting, `/dev-live` or the hourly chat check starts them again. Twitch sends us no going-live signal, so a stream that starts can wait up to one hour for its first reminder or drop. Open loot windows still close and owed summaries still go out.

- `server/room-parking.ts`: the parking rules and the unpark and park checks.
- `server/channel.ts`: the `parked` column, skipping parked timers in the alarm, and the wake and park calls.
- `server/room-bot.ts`: the debug status line and the loot close line show a parked timer as waiting for the stream.
- `server/room-routes.ts`: `POST /dev-live` wakes a parked room.

The overlay reads `GET /api/state/:channel` once per fresh page load instead of three times. The channel-off check's answer is the arena's first snapshot, so the client no longer fetches it again when the socket opens. A socket that opens still gets its snapshot at once, and the client reads again after a reconnect or when the first read failed.

- `src/served/arena-client.ts`: takes the page's first read and reads again only after a reconnect or a failed first read.
- `src/served/overlay-sync.ts`: passes the first read to the arena client.
- `src/served/overlay.ts`: the channel-off check keeps its answer as the first read.
- `tests/arena-browser.ts`: asserts one state read on a fresh load.
- `docs/CONTRACTS.md`: section 3 on the state reads.

A plain chat line on a signed-up channel no longer costs an AuthStore request. The bot only acts on lines that start with `!`, and any other line got a 204 whether the channel was on or not, but the Worker first asked AuthStore whether it was on whenever its one-minute copy was missing. Per such line: 1 AuthStore request before, 0 after, counted in a unit test. That is at most one request a minute per channel and isolate; how many isolates serve one chat is not measured. Risk: low.

- `server/eventsub.ts`: a plain line the bot reads is answered before the channel check. Commands, sentry channels and channels read as the broadcaster keep the old order.
- `docs/CONTRACTS.md`: section 4 on plain lines.
- `tests/fewer-trips.test.ts`: counts the reads for plain lines and commands, and covers channels that are off.

Unused code was removed from the developer API and the page helpers with no change in behaviour.

- `server/developer.ts`: unused request field, unused exports and optional parameters removed from the developer API.
- `src/ui.ts`: unused sprite handle methods, pet option and parameters removed from the page helpers.
- `src/dev.ts`: unused state fields removed from the developer page.
- `src/api.ts`: comments on the any-typed data field corrected.
- `src/parse.ts`: unused type exports removed.
- `tests/lazy-sprites.test.ts`: two cases for the removed sprite methods deleted.

The home page's phone styles set the roll line in one block, not two. The two `.plate` rules inside the 760 px query are merged, so the font size and the max width sit together. The page looks the same.

- `src/intro/intro.css`: the two `.plate` blocks are one.

Lines: 3 removed, 1 added.

Risk: low, every selector keeps the same values.

Left for later:

- `public/dashboard.css` has a `justify-self: end` that the same rule overrides a few lines below; the chat-first pages branch already removes it.

Three bits of repeated code are gone from the offline scoring scripts, and their results stay the same. The cutout set script now imports the `Credit` type from its shared library instead of repeating it. The rig scorer reuses its existing canvas context for the mask instead of making a second one. The tap scorer keeps the binary mask it already builds and reuses it for the contact sheet instead of cutting the confidence map again.

- `scripts/lib/cutout-score.ts`: exports `Credit`.
- `scripts/cutout-set.ts`: imports `Credit` and drops its local copy.
- `scripts/rig-score.ts`: draws the mask on the existing context.
- `scripts/sprite-score-tap.ts`: stores the cut mask and reuses it in the contact sheet.

Lines: 21 removed, 10 added (git diff --stat over the four scripts).

Risk: low, offline scripts only.

Left as it is, on purpose:

- `scripts/lib/rollout.ts`: the bare rollback command is written out more than once; one helper would add as many lines as it removes, and `tests/rollout.test.ts` pins the printed text.
- `server/channels.ts`: the same comment sits above three casts, because the `casts-need-why` rule asks for a reason at each one.
- `src/intro/chat.ts`: the three short comments give the reason for each `!`; removing them would remove no line.

Saving a fighter with a built-in character asks the channel's room once instead of twice. The Worker used to read the room's own character list on every save, though a built-in character wins over it. Per such save: 2 room requests before, 1 after, counted in a unit test, and one wait less for the viewer. The skipped read was 50 rows and 2,710 bytes on a test channel with 24 own characters. A channel's own characters and viewer sprites are checked as before. Risk: low.

- `server/worker.ts`: `profile()` looks in the built-in list first and asks the room only for other ids.
- `tests/fewer-trips.test.ts`: counts the room requests, and covers own, foreign and unknown characters.

The 39 Sengoku and Xianxia fighters in the character build are now one line each. The expanded list of 179 fighters is identical entry by entry, in the same order, to the hand-typed version.

- `scripts/build-characters.ts`: `wyHero`, `wyMob` and `wyBoss` build the frame paths.
- Lines: 1009 removed, 74 added (`git diff --stat` for the script).
- Risk: low. This is an offline script, and no shipped picture or JSON changes.

`bun run test:all:box` runs the whole browser and end-to-end suite except `tests/ui.ts` on cloud boxes, one job per box, at most eight at once, so this machine stays free. It prints one summary and fails when a test fails or a box could not run. `node scripts/test-all.ts <name>...` runs only the named tests.

- `scripts/test-box.ts`: the box runner, the per-job output tails, the summary and the exit code.
- `scripts/lib/test-box.ts`: the job list, the remote command for each job, the verdict and the summary text.
- `scripts/lib/check-box.ts`: `BOX_PRELUDE`, the box setup moved out of `scripts/check-box.ts`.
- `scripts/check-box.ts`: builds its remote command from `BOX_PRELUDE`; behaviour unchanged.
- `scripts/test-all.ts`: named tests (`node scripts/test-all.ts <name>...`) and one shared server start.
- `package.json`: the `test:all:box` script.
- `AGENTS.md`, `docs/DEVELOPMENT.md`: the box command.

Removes repeated test work: two assertions that repeated another one are gone, and every other check keeps its expected value.

- `tests/upload.test.ts`: drops an unused import and a `typeof` check that only repeated it.
- `tests/channel-chat.test.ts`: drops the `reply` assertion for retired words; the `replies` assertion on the line above checks the same notice, and the server sets `reply` to `replies[0]`.
- `tests/security.test.ts`: parses `public/_headers` once at module level; the two header tests read values from that list, and a missing header fails.
- `tests/upload-workerd.ts`: encodes the shared 256 by 64 picture once, not once per upload.

Left as it is, on purpose:

- `tests/overlay-motion.test.ts`: the `FLASH_FILTER` test stays, because it is the only check of those strings.
- `tests/channel-loot.test.ts` 384-400 is the only test where the account age is looked up at `!loot` time.
- The 2500 ms wait in `tests/arena-browser.ts` proves that no further looks read happens.
- The 1500 ms wait in `tests/e2e-local.ts` is the window in which page or CSP errors would show.

## 0.34.6 - 2026-12-25

The `/play/` picker and `!top` read only the fighters they show, so a channel's leaderboard is no longer built and sent in full for every picker load.

- `server/room-routes.ts`: the room's `/leaderboard` takes `?top=N` and returns the first N ranked rows. It reads only N rows, or the usual 100 when a duel result is still hidden or an unranked fighter is among the N.
- `server/room-leaderboard.ts` (new): the board itself, moved out of `room-routes.ts` so that file stays under its size guard.
- `server/worker.ts`: the picker asks each room for `/leaderboard?top=3`.
- `server/room-bot.ts`: `!top` asks for the first five rows.

## 0.34.5 - 2026-12-25

A waking channel no longer reads every owned item.

- `server/pets.ts`: the room start finds unrolled pets through a partial index on `owned_items` (`owned_items_unrolled`), and the legendary list is one `IN` query. Which pets get rolled is unchanged.

## 0.34.4 - 2026-12-25

The character picker shows a ready picture per built-in character instead of drawing each one in 3D in the browser, so opening the picker and scrolling it costs far less CPU; the 3D drawing stays as the fallback when a picture fails to load.

## 0.34.3 - 2026-12-25

Second step to keep the internal secret out of Workers Logs: new log entries hide its value.

- `server/internal-key.ts`: the Worker and the daily backup send the secret as `X-Mini-Internal-Secret`. Rooms and AuthStore have taken that name since 0.34.2 and still take `X-Mini-Internal`. Don't roll back past 0.34.2 from here.

## 0.34.2 - 2026-12-25

The unit tests run about 45% faster on the cloud box (10.7 s to 5.8 s), with the same 882 tests.

- `tests/register.ts`: a Node compile cache under `node_modules/.cache`, and `module.registerHooks` for the `cloudflare:workers` stub.
- `tests/agent-rules.test.ts`: the checker processes of one case run side by side.
- `tests/channel.test.ts`: split by topic into five files that run side by side; the shared room harness is `tests/channel-room.ts`.

First of two steps to keep the internal secret out of Workers Logs.

- `server/internal-key.ts`: rooms and AuthStore take the secret as `X-Mini-Internal-Secret`, a name Workers Logs hide, and still as `X-Mini-Internal`. Senders switch in the next release, so a gradual rollout never mixes versions that refuse each other.

Character tiles that stand still now load one small picture of the character instead of its whole animation sheet.
The sheet loads when a tile is hovered, focused or picked, and the picture stays on screen until it arrives.

- `scripts/build-idle.ts`: writes `public/assets/idle/<id>.png`, one frame of each built-in sheet, cropped losslessly.
- `scripts/build-characters.ts`: writes the idle picture for each new character.
- `src/ui.ts`: still tiles draw the idle picture; a character without one (uploads, custom) uses its sheet.
- `public/_headers`: `/assets/idle/:name.png` gets the same cache rule as the sheets.

## 0.34.1 - 2026-12-25

After "Show all" on the fighter page, the remaining character sheets load as they scroll near the screen. Before, a slow device, or a switch to another tab and back, downloaded all of them at once.

- `src/voxthumb.ts`: 3D thumbnails draw only when their tile nears the screen; the idle pass over every shown tile (`voxAll`) is gone. Tiles scrolled past before their turn no longer hold up the ones on screen. A sheet that takes over 10 s to arrive still gets its thumbnail.
- `tests/ui.ts`: after "Show all" and a tab switch the page fetches only nearby sheets, and the last tile gets its thumbnail once scrolled to.

## 0.34.0 - 2026-12-25

On phones the header's links no longer run into the PixFray wordmark on the privacy, changelog, sign-up and owner pages.

- `public/dashboard.css`: up to 480px, a bar with "For streamers" and "Pick your fighter" leaves "See a duel" to the footer; up to 350px the mark stands in for the wordmark.
- `tests/ui.ts`: measures the header on every page from 320px to 480px.

A terms page at `/terms/`, linked next to Privacy in every footer.

- `terms/index.html`: who can use PixFray, art and names that aren't allowed, what can be removed, no guarantees, not part of Twitch.
- `server/hosts.ts`, `server/worker.ts`, `cloudflare.config.ts`, `public/_headers`: the page is routed and protected like `/privacy/`, and is in the sitemap.

## 0.33.2 - 2026-12-25

The leaderboard order now has an index. `server/ranklog.ts` creates `profiles_rank` (elo desc, wins desc, username case-insensitive) when a channel room wakes, so the top-100 read (`!ranks`, `/api/leaderboard`, the `/play/` picker) walks the index instead of sorting every profile. Rows and order are unchanged, ties included. `tests/leaderboard-index.test.ts` checks the query plan and the order. If the one-time index build is refused, the room logs it, starts anyway and tries again on its next start.

## 0.33.1 - 2026-12-25

All the pull request checks run with one command on a cloud box.

- `bun run ci:box` (`scripts/check-box.ts --ci`): format, lint, types, unit tests, build and audit on the box, and a
  secret scan of the branch's history here. It refuses uncommitted changes.
- `bun run check:box` no longer falls back to this machine when a box starts with a broken `.git`.

The fighter page no longer downloads all 194 character sheets (about 19 MB) on open: a collapsed picker loads the 12 or 13 it shows. "Show all" still loads the rest, for the 3D thumbnails.

- `src/ui.ts`: `addSprite` takes `lazy`; a lazy sprite waits on one shared IntersectionObserver (200px margin) before it requests its picture, and `destroy()` stops watching it.
- `src/dashboard/state.ts`: `thumb()` passes `lazy: true` for the character picker (after its first 12 tiles) and Ranks; the `/play/` channel rows pass `lazy: false`.
- `tests/lazy-sprites.test.ts`: lazy sprites request nothing until they intersect, then load their current picture.
- `tests/ui.ts`: the collapsed picker fetches fewer than 40 character sheets.

The overlay's look lookup (`GET /looks`) now finds each login through the case-insensitive profile index instead of scanning every profile in the channel. Same answers, same keys and same masking of hidden duels.

- `server/room-routes.ts`: the `/looks` query filters on `username COLLATE NOCASE` instead of `lower(username)`, so `profiles_username_ci` is used.
- `tests/looks-index.test.ts`: the query plan must use the index, and logins match in any letter case.

Each room start no longer reads every profile row. The start-time balance clamp ran on every wake, so a room with N profiles read N rows per start; it now runs only while one of the two non-negative balance triggers is missing, which keeps repairing old rooms once.

- `server/balances.ts` (new): `ensureBalanceTriggers` runs the clamp only when `profiles_money_nonneg_update` or `profiles_money_nonneg_insert` is missing, then creates both triggers. `server/channel.ts` calls it in the constructor.

The home page's film and bevel shaders are checked by what they draw, not only that they load.

- `tests/shaders.ts`, `tests/shaders-page.ts`: render each shader alone at a fixed time on a known picture and check
  the pixels (`bun run test:shaders`; also part of `bun run test:all`).

## 0.33.0 - 2026-12-25

Pull request checks run on CircleCI; deploys stay on GitHub Actions.

- `.circleci/config.yml`: format, lint, types, unit tests, a production build, the dependency audit and the secret scan in one job, with no secrets. Node, Bun and gitleaks are pinned by digest or checksum.
- `.github/workflows/ci.yml`: the same steps, now only for pull requests from forks and manual runs.
- `tests/toolchain.test.ts`, `tests/dev-release.test.ts`: the CircleCI Bun version follows `packageManager`, and the job keeps every check.

The home page opens on an example chat beside the ring instead of a scroll tour. A visitor sends `!fight @rin` and
watches the duel it starts. The tour's chapters (odds table, ladder, loot, stream) are gone from this page.

- `src/intro/chat.ts`: the example chat, HP plates and roll line. It runs without WebGL, over two stills in
  `public/assets/home/`.
- `src/intro/duel.ts`: the sample duel's timeline, with its numbers inside the real rules' ranges.
- `src/intro/main.ts`, `src/intro/world.ts`: the 3D ring follows that timeline; the tour's scenes are removed.

The privacy page says what Cloudflare's request log keeps about a visit.

- `privacy/index.html`: a new section names the IP address, rough location, browser, address, referring page and time, and the seven days they are kept. Checked against the fields and ages of production's stored logs.
- `docs/LIVE_FIX.md`: Workers Logs are kept 7 days, not 3.

The production smoke test no longer fails when runs back to back reach the edge rate limit.

- `scripts/lib/prod-check.ts`: `readOnlyGet` waits out an HTML 403 or 429 and asks again, at most twice, as the staging check does. The Worker's own JSON refusals still count as answers.
- `tests/prod-check.ts`: an edge-cache repeat read that isn't a 200 is reported with its status, not as a missing cache hit.

## 0.32.0 - 2026-12-24

Fighters on the overlay go their own way instead of bunching up, and the overlay loads far less.

- `src/served/crowd.ts`: `walkStep` strolls each fighter to a spot of its own between its neighbours, then rests.
  Before, a walker followed a neighbour going its way and turned only when met head-on, so within minutes the stage
  marched one way in a clump. The gap to keep grows as the stage empties (`roomGap`, `floorGap`), and a stage holds width / (1.1 × size) fighters (29 at 1920 px, was 42).
- `src/served/overlay-sprites.ts`: a character's pictures load when it first comes on stage, not all 194 (18 MB) at
  every start. A failed load is retried after 30 s, and one that takes over a
  second shows the plain figure meanwhile.
- `src/served/overlay-draw.ts`: everyone stands on one floor line (each had a random height of 0 to 28 px), and a
  nameplate that would cover another moves a row lower. Names draw at 16 px (was 20) and titles at 13 px (was 14), in Tahoma, a lighter shade of the
  chat color and a solid black outline, so they stay readable on a phone and on a PC with chat open. Fighters and nameplates draw on whole pixels, so slow walks
  don't shimmer.
- `tests/overlay-bench.ts`: what the overlay costs a streamer, per frame and at start.

Signed-in requests make fewer round trips, the overlay's look lookups are cached for 2 seconds, and a viewer whose AI redraws failed 3 times in a channel gets no more there that day, so repeated failures use up less of the site's daily limit.

- `server/request-auth.ts`: a signed-in request to a channel route reads its session, the owner record, the channel record and the cached moderator verdict in one AuthStore call (`readSignedIn`) instead of up to four. An AuthStore without the method gets the old calls.
- `server/worker.ts`: `GET /api/looks/:channel` is kept 2 s in the edge cache per login list; the owner's and the dev token's answers are not stored.
- `server/sprite-ai.ts`: after 3 failed AI redraws by one viewer in one channel in one UTC day, the room refuses more until the next day, before the site counter and the model. `sprite_usage` gains `ai_failed`.
- `server/hosts.ts`: `safeNext` answers `/` for a return path that resolves to one starting with `//`, such as `/x/..//evil.example`. It and `seoFile` moved here.

## 0.31.0 - 2026-12-24

The setup step "Add the overlay to OBS" now has four quick picks: character size, duel sounds, whether the bot posts by itself (loot drops and the !fray reminder), and whether the bot replies with full or compact lines. Later, change the size under Stream setup, Overlay settings, and the rest on the Rules tab (Chat bot, Loot drops, Overlay). Compact replies (`botCompact`) are off by default, so existing channels keep their lines.

New channels start "Lively": loot drops every 15 minutes and the !fray reminder every 30 minutes. Channels that already have settings keep them.

Loot drops now run on every channel with the bot (`LOOT_CHANNELS` set to `"*"`). A saved custom command named !loot or !drop still wins over PixFray's.

- `server/model.ts`, `server/game.ts`: the `botCompact` setting and the new-channel defaults.
- `server/loot.ts`, `server/replies.ts`: compact lines and `lootRuns`, the one check for "does loot run here".
- `site.config.js`: loot on every channel.
- The bot opens no drop and posts no loot summary or reminder on a channel that is turned off, and opens no drop where a saved !loot answers.

## 0.30.1 - 2026-12-24

Each step of a sign-up prints one line to Workers Logs, so a sign-up that stops can be placed.

- `server/sign-up.ts`: `logSignUp` prints `{log:"signup", message:<step>}` when the question is asked, shown, cancelled,
  answered, refused or fails. Lines about a named account hold the channel name, never a token, account id or IP address.
- `server/auth.ts`: the steps before the question: sent to Twitch, and each reason a sign-up is refused on the way back.
- `node scripts/logs.ts --source signup` reads them; docs/LIVE_FIX.md "Follow a sign-up" says what each line means.
- `privacy/index.html`: says the server logs note sign-up steps and that most name the channel.

## 0.30.0 - 2026-12-24

Sign-up asks which channel to set up before anything turns on, and the last required setup step is the bot answering `!fray`.

- `server/sign-up.ts` (new, split from `server/auth.ts`): a sign-up waits sealed in AuthStore for 10 minutes after
  Twitch. `GET /auth/confirm` names the account; a same-origin `POST` turns the channel on, signs in and joins the bot,
  or forgets the sign-up. Before that there is no channel, session or stored broadcaster token.
- `src/start.ts`: "Set up PixFray on <name>?" with **Yes, set it up** and **Use another account**, which explains
  switching on Twitch. Turnstile loads only with a sign-in link.
- `src/admin/stream.ts`: a `!fray` step after the overlay step, Done when the bot heard a command and Twitch took an
  answer; a line naming the channel with **Switch account** until the overlay is in OBS.

## 0.29.0 - 2026-12-24

Stream setup now walks a streamer through three steps in order, one open at a time, and the steps turn Done by themselves.

- `admin/index.html`, `src/admin/stream.ts`, `src/admin.ts`: the bot step comes first, then the overlay, then the moderators. One step is open at a time; finished steps fold to one line with a Show button, and the step you opened stays open through the 10 second refresh. "Next:" points at the first step not done.
- `src/admin/stream.ts`, `src/served/overlay-welcome.ts`: the overlay step is Done once any overlay has connected. While waiting it says "Waiting for OBS"; when OBS connects it says "It's working, look at OBS" or "OBS is connected.", and a short welcome fight plays once per channel, on its first overlay. A channel that already has saved fighters skips it.
- `src/admin/stream.ts`: two or more connected overlays show a Check badge with the real count; three or more say PixFray was added more than once.
- `admin/index.html`, `src/obs-link.ts`, `src/setup.ts`: the overlay settings sit in one closed "Overlay settings" box. Only the open live overlay link carries `preview=1`.
- `src/admin.ts`, `src/admin/stream.ts`: the bot joins chat at sign-in when Twitch allowed it, and its step says "It joined when you signed in." If that join fails, the bot step opens with Connect chat ready.
- `public/dashboard.css`: folded step layout; it wraps at 390 px without overflow.

The Stream setup tab has a tile that streamers drag onto the OBS preview to add the overlay, so nobody types a size.

- `admin/index.html`, `src/setup.ts`, `src/obs-link.ts`: the tile is the overlay link plus OBS's `layer-name`, `layer-width` and
  `layer-height`; a click copies the link. The by-hand steps and the URL field fold under one line.
- `public/dashboard.css`: `.obs-tile`, hidden on touch screens.

## 0.28.1 - 2026-12-23

The repository is public, so sentry mode's channel list and limits, and the error tracker's address, are now Worker
secrets instead of code. Set both secrets on a Worker before deploying this version to it: without them sentry mode
records nothing and no error reports are sent.

- `SENTRY_CONFIG` replaces `site.config.js` `sentry`: `{"channels":[...],"levels":{...}}`. `levels` can change any
  number in `SENTRY_LEVELS` (`server/sentry-rules.ts`), which stays as the default; a mistake in it keeps the defaults.
- `GET /api/sentry/:channel` answers `customLevels`, true while the secret's limits are in use.
- `ERROR_REPORT_DSN` replaces `site.config.js` `errors`, so a copy of the site no longer reports to our project.
- The Discord level texts no longer name account ages, since the limits can change.
- `.gitignore`: `.decisions.json` and `semantic-review/`, local notes.

## 0.28.0 - 2026-12-23

A queued fight that ran out of its 2 minutes left the line silently, so the challenger kept waiting. The bot now says so.

- `server/game.ts`: a queue entry that only ran out of time adds a `queue_expired` event; one dropped for another reason
  (duels or bot off, chat gone, a fighter removed) still adds nothing. `queueNextAt` also returns an entry's
  `expiresAt`, so the alarm wakes at the 2 minutes instead of at the next unrelated wake.
- `server/fight-queue.ts` (new): the line's limits and which entries are dead, moved out of `server/game.ts`.
- `server/replies.ts` (`chatEventText`), `server/room-bot.ts`: the line, said once, under the reply cap.
- `server/channel.ts` (`unsaidSince`): a page read that noticed a timeout before the alarm did used to swallow its line,
  for an expired challenge too. The alarm now runs at once and says it.

## 0.27.6 - 2026-12-23

`bun run typecheck` now ends with `scripts/agent-rules.ts`, a check of the repo rules that reviews keep catching.

- Hard rules: mod badges only through `MOD_BADGES`, no `src/` imports in `server/`, no site values as literals, no
  wrangler, a second key on time-only `ORDER BY`s, exact dependency versions, `AGENTS.md` within 8,192 bytes, and real
  names in `.coderabbit.yaml`.
- Counted rules, which may fall but not rise (`scripts/agent-rules.baseline.json`): casts with no reason, clock and
  random reads in game rules, and files over 800 lines.
- Nine queries sort rows with the same time by `rowid`, so their order no longer varies.
- `server/discord.ts` and `server/chat-bots.ts` read the site origin and bot login from `site.config.js`;
  `src/served/chat.ts` drops the unused `badges` field; `postQueueTurn` takes `now` from its caller.

The automatic cutout in the sprite maker takes about half the time, with the same masks and sprite art on the test
pictures, and two test files and one check script finish sooner.

- `src/autosprite.ts`: `d3` no longer uses `Math.hypot`, and `Flow` keeps its edges in typed arrays and stops a search
  once it reaches the sink.
- `tests/autosprite-same.test.ts`: fixed synthetic pictures keep the masks and sprite art stored from before the change.
- `scripts/lib/cutout-threads.ts`: the pinned cutout score is computed on four threads.
- `tests/short-waits.ts`: `channel.test.ts` no longer sits through the full waits between chat lines; the test of the
  one-second gap still does.
- `scripts/strict-check.ts`: asks `tsc` about its five programs at once.

The GitHub repository is public again, so the docs no longer call the source private.

- `README.md`, `docs/DEVELOPMENT.md`, `.github/workflows/ci.yml`: wording only; CI triggers are unchanged.

Two output fixes in the local rollout tooling, found on the first production release with it (0.18.15).

- `rollout status`, `check` and `rollback` showed a version deployed before the `BUILD_COMMIT` binding as "unknown
  commit". They now name the commit from its `main-<sha7>` tag, marked `(from tag)`, through the same lookup the
  deploy guard uses (`commitFromTag` in `scripts/lib/deploy.ts`, shared by `liveCommit` and `versionLine`).
- `rollout status` on a version that a full deploy put at 100% suggested a bare `rollout rollback`, which refuses
  there. Its undo line now comes from `rollbackCommand` (also used by `rollout check`'s failure hint): bare during a
  split or right after a promote, else `--version <uuid>` with the version a bare rollback would pick. When
  the deployments list names no earlier version, it prints a literal `<uuid>` to fill in.

## 0.27.5 - 2026-12-23

A local server (`bun run dev`) no longer starts with the live chat bot's settings.

- `cloudflare.config.ts`: `cf dev` is told by its mode, not by a "dev" argument the config never saw. The chat bot,
  sentry mode, loot drops, Workers AI and the other cloud bindings are off there. A build or deploy with
  `--mode development` now fails instead of dropping them.

The owner page shows how far new sign-ups get: sign-up page opened, signed in with Twitch, channel turned on, overlay
connected, first duel finished.

- `server/setup-steps.ts`: page opens and new sign-ins are anonymous totals per day, kept 31 days; each room keeps the
  time of its first overlay and its first finished duel. Counting starts with this release.
- New `GET /api/dev/signups`; `GET /api/dev/progress` also answers `firstOverlayAt` and `firstDuelAt`.

## 0.27.4 - 2026-12-23

Unexpected server errors reach Sentry, so they are seen without reading the logs.

- `server/error-report.ts`: sends the scrubbed message, stack and path through `@sentry/core`, at most once per 10
  minutes for the same error on the same path and 20 an hour per isolate. `logRoomError` and `logWorkerError` call it.
- `server/channel.ts`: an alarm error outside the guarded steps is now logged before it is thrown on.
- `site.config.js`: `errors` holds the public DSN per environment (`ERROR_DSN`); a local server sends nothing.
- `privacy/index.html`: says what an error report contains.

The Sentry CLI targets the right project when run from this repo.

- `.sentryclirc`: default org `nesszer`, project `pixfray`; no token.
- `docs/DEVELOPMENT.md`: how to sign in.

## 0.27.3 - 2026-12-23

A redelivered `!sentry` no longer runs twice. A late copy of `!sentry off` could undo a newer `!sentry on`, and every copy
sent another Discord notice.

- `server/worker.ts`, `server/room-routes.ts`: the room claims the chat message id (`sentry:<id>` in `eventsub_seen`)
  before `POST /sentry/settings` changes anything, and a repeat gets no Discord answer. A change that
  fails to save gives the id back. This covers the status and usage
  answers too. The id travels in the query, so a room still on the previous version keeps taking the command during a
  gradual rollout.
- `server/eventsub.ts`: `SentryCommand` carries the chat message's id and Twitch timestamp.

## 0.27.2 - 2026-12-22

A late Twitch retry that keeps its timestamp can no longer run a room command twice, and a rollout says out loud when
it cut another session's deploy out of traffic. `!sentry` runs in the Worker before the room's dedupe, so a retry can
still repeat it, as before. Both came from a model check of the dedupe windows and the rollout guard.

- `server/dedupe.ts`: a message id is now remembered from the message's own Twitch timestamp, the number
  `server/eventsub.ts` checked, instead of from when the room received it, and the window is
  `EVENTSUB_DEDUPE_MS` = `EVENTSUB_MAX_AGE_MS` + `EVENTSUB_CLOCK_MARGIN_MS` (11 minutes) with a stated one-minute margin
  for the room's clock and hop. Both limits are exported so `server/eventsub.ts` reads them instead of its own numbers.
  An id used to be forgotten 10 minutes after the first delivery, while a redelivery can legally arrive later than that,
  so a late retry replayed the command. The takeover and the sweep now forget an id only strictly past the window, so
  they never disagree with each other about a row on the boundary; the window ends a margin after the Worker's, not on
  the same millisecond, and it assumes a retry keeps the original timestamp. A retry stamped fresh is covered by the
  game's own `appliedMessageIds` list, which guards only the reducer commands (`!fight`, `!accept`, `!decline`,
  `!rematch`) - `!fray`, `!give` and `!pay` run through `QUICK_COMMANDS` and stay exposed to one
  (`docs/CONTRACTS.md` §4 step 5).
- `scripts/lib/rollout.ts`: `raceAfterCreate` and `restoreCommand` read the deployments list again after a split's
  create. `workers deployments create` takes no expected-deployment precondition, so the check before it can narrow the
  race window but not close it; a deployment that lands inside it is now named, with the command that puts it back.
  `ourDeploymentId` works out which deployment the create made by matching the versions and message it sent, and the
  restore line says which deployment to see still-newest in `rollout status` before running it. That after-image comes
  from `readDeployments`, which takes the `cf` call and answers a failed read or unreadable output with nothing, so the
  rollout reports an unverified create instead of ending on a "deployments list failed" line.

## 0.27.1 - 2026-12-22

Format, lint and type checks now run on Bun 1.5.0's built-in tools, which are faster and use less memory. Tests, the
build, deploy and the other scripts stay on Node.

- `package.json`: `bun fmt`, `bun lint`, `bun check`; `packageManager` pins `bun@1.5.0`; `oxfmt`, `oxlint` and
  `oxlint-tsgolint` removed.
- `.github/workflows`, `scripts/check-box.ts`: use the same Bun version.
- `tests/toolchain.test.ts`: fails when a pin drifts or an old tool comes back.

`!feedback` messages are easier to read in Discord.

- `server/discord.ts`: the viewer's words are the biggest thing on the card, with who and where above and small links below.

## 0.27.0 - 2026-12-22

`bun run check:box` runs the full check on a cloud box, so several checkouts can check at once without slowing the Mac.

- `scripts/check-box.ts`: runs `bun run check` through `box run`, or on this machine when the check never started on a box.

- `!feedback <text>` (alias `!suggest`) sends the site owner feedback from any channel's chat; rows are read at GET /api/feedback/<channel>.

Browser tests take turns on a machine. Several checkouts testing at once shared one graphics card with the screen and
made the owner's Mac lag.

- `tests/chrome.ts`: `launchChrome()` waits until no other browser test on the machine has Chrome open.
- `tests/ui.ts`: opens 2 pages at once instead of 4; `UI_JOBS` still changes it.

## 0.26.0 - 2026-12-22

A refused `!fight` now waits in line and the challenge goes out by itself when the arena is ready.

- `server/game.ts`: the fight line, joining, leaving and turns.
- `server/channel.ts`, `server/room-bot.ts`: the alarm opens a turn after the result lines and posts the call line.

## 0.25.1 - 2026-12-22

Recolored fighters no longer turn invisible on stream after the browser's graphics process restarts.

- `src/served/pixels.ts`, `src/served/pets.ts`: the cached copies of recolored fighters and of pets stay in main memory. On the graphics card they went blank with a restart and the overlay kept drawing the blank copy until it was reloaded.
- `tests/overlay-gpu-restart.ts`: crashes the graphics process of a test Chrome and checks every cached copy still has pixels.

## 0.25.0 - 2026-12-22

A challenge now waits 60 s for an answer by default, up from 30 s.

- `server/model.ts`: `challengeTimeoutMs` defaults to 60000.
- `server/game.ts` `normalizeGameState`: a channel still at 30 s moves to 60 s once (`challengeTimeoutSchema` 2). Any
  other value stays, and a mod can set 30 s again afterwards.

## 0.24.0 - 2026-12-22

Fixes from the agent-safety audit: money can't go negative, and the test tooling stops misleading agents.

- `server/room-economy.ts`: `!give` re-reads the receiver inside the transaction and answers `target_not_found` if they were removed during the Helix lookup, so the giver keeps the dollars.
- `server/channel.ts`: `profiles` gets triggers that abort any write leaving `dollars` or `style_dollars` negative; the room clamps old negative rows once on start. `alarm()` runs the tick, expired challenges, results and reminder each in its own guard and logs which one failed.
- `openLootDrop` takes a clock and opens the window when it is called; one `CHAT_BOTS` list in `server/chat-bots.ts` (the overlay keeps a copy in `src/served/chat-bots.ts`, checked equal by a test); one `MOD_BADGES` in `server/badges.ts`; EventSub dedupe uses `EVENTSUB_DEDUPE_MS`.
- `server/worker.ts`: an unexpected error is still logged when there is no execution context.
- Tooling: `scripts/doctor.ts` runs first in `check` and `test:unit`; `test:all` names a missing `.dev.vars`; `@cloudflare/vite-plugin` is pinned exactly.

Browser tests no longer leave Chrome or its profile folders behind, and run hidden by default.

- `tests/chrome.ts`: a small watcher process ends Chrome when the test process ends, even when it is killed.
- `tests/chrome.ts`: headless unless `HEADLESS=0`.
- `tests/chrome.ts`: `close()` removes its profile folder; each launch removes leftover ones older than a day.

Viewer sprites of full-body people can walk with moving legs; a moderator approves the frames.

## 0.23.0 - 2026-12-22

A scored picture set for the automatic sprite cutout, so a change to it can't make cutouts worse unnoticed.

- `tests/fixtures/cutout/`: 26 public-domain and CC0 pictures (busts, full-body people, animals, drawings,
  landscapes, flat backgrounds) with truth masks from alpha cutouts, built by `scripts/cutout-set.ts`.
- `scripts/sprite-score.ts` (`bun run score:cutout`): per-picture IoU and keep-whole decisions, the means,
  `--sheet` contact sheet, `--write-baseline`.
- `tests/cutout-score.test.ts`: pins the baseline (mean IoU 0.453, subject pictures 0.452, 16/26 keep-whole
  decisions right).
- `scripts/lib/png-io.ts`: decodes 8-bit grey and grey+alpha PNGs; `encodePngRgb` writes filtered RGB PNGs.

Follow-ups to the test site's devtools sprite seed (`/api/devtools/:channel/sprite`).

- `server/worker.ts`: a DELETE body over 1 KB now gets 413 `body_too_large` ("Send only {login}: the body is larger
  than 1 KB") instead of the POST's "The sprite is larger than 64 KB".
- `tests/channel.test.ts`: a seed at the channel's 300-approved cap is refused with 409 `live_limit` and leaves no
  row behind.

Viewers can tap the subject of their picture to cut out their fighter sprite on the fighter page.

- `src/sprite-maker.ts`, `src/tap-worker.ts`: the source picture is shown on a canvas once loaded; a tap (or
  **Pick the subject** for the picture's center) marks the point and a module Web Worker runs MediaPipe's Interactive
  Segmenter (MagicTouch) on the GPU when available, else the CPU, returning a per-pixel confidence mask. A second tap
  replaces the first; **Clear tap**, a new file, unticking **Remove the background**, or an AI redraw goes back to
  the automatic cutout. A failed load shows "The tap tool could not load. Your picture uses the automatic cutout."
  and keeps the automatic cutout.
- `src/spritify.ts`, `src/sprite-worker.ts`: `removeBackground(img, tap?)` / `spritify({tap})` cut with the raw
  model mask (`TAP_CUT` 0.5), the variant that scored higher (subject mean IoU 0.934 against 0.922 fused); the fused
  hint path in `src/autosprite.ts` is removed as dead code.
- `src/tap-files.ts`, `vite.config.ts`: `@mediapipe/tasks-vision` 0.10.35 is pinned; the tap worker is its own
  chunk and the wasm files are copied from node_modules into `/assets/build/mediapipe-0.10.35/` at build time (not
  checked in). Nothing is requested until the first tap; the 6.2 MB model comes from storage.googleapis.com and is
  checked by size and SHA-256.
- `server/security.ts`, `public/_headers`: `WORKER_CSP` on `/assets/build/*` allows `'wasm-unsafe-eval'` and
  `https://storage.googleapis.com` for the tap worker; pages keep `PAGE_CSP` without either.
- `scripts/sprite-score-tap.ts`, `tests/fixtures/cutout/tap-scores.json`: scores only the raw mask that ships, and
  records `ships: {mask:"raw", cut:0.5}`.
- `tests/spritify.test.ts`, `tests/security.test.ts`, `tests/cutout-score.test.ts`, `tests/ui.ts`,
  `tests/csp-helper.ts`: unit and browser coverage (no tap-tool request before the first tap, tap changes the sprite
  and loads wasm, clear returns to automatic, failed model falls back with the message, long tasks <= 200 ms).
- Docs: `docs/STREAMER_SETUP.md`, `docs/PAGES.md`, `docs/CONTRACTS.md`, `docs/ASSET_LICENSES.md`,
  `docs/DEVELOPMENT.md`.

## 0.22.0 - 2026-12-21

The bot's command names match what the site advertises, with old names kept as hints or retirement notices.

- `server/replies.ts`, `server/room-bot.ts`: `!new` replaces `!changelog` (legacy hint "!changelog is now !new. "); `!top` moves to the legacy hints ("Use !ranks instead of !top. ") and still runs `!ranks` once.
- `!pet`, `!stats`, `!look` and `!elo` are retired: they answer one notice line ("!elo is retired. Use !ranks for the leaderboard.", "!<word> is retired. See your fighter on <link>") with no old output, with or without a target. Pets, boosts, Elo, upgrades and the fighter page are unchanged.
- Legacy words keep their existing custom-command precedence and stay reserved; retired names stay free, and existing custom rows with those names still win. Retired notices share the ordinary reply cap and obey bot-off and subscription checks.
- `server/room-routes.ts`: fake chat drops the `!pet` quick path and gives the same hints and notices.
- `!daily` replaces `!checkin` in chat and current setup instructions. Rewards still count once per live stream, not per calendar day; points, streaks and offline test mode are unchanged.
- `!checkin` executes the same action once and prefixes the normal reply with "!checkin is now !daily."; links stay last.
- Existing saved custom `!checkin` commands keep precedence. Both daily words are reserved against new custom commands.
- Test-site fake chat accepts both daily words and keeps the reward JSON fields.
- Help, reminders, pages and docs advertise only current commands.

## 0.21.1 - 2026-12-21

The test site's dev token no longer acts as the owner on `/api/sentry/*`: nothing sends it there, so it now gets
401 like any signed-out caller. On `/api/assets/*` its writes go through `DEV_TOKEN_ALLOWED` like `/api/dev` and
`/api/admin`: `POST` and `DELETE` (the bulk uploads in tests/upload-workerd.ts) still work, any other method gets
403 `dev_token_not_allowed`, and reads are unchanged.

The test site can give a devtools bot a real approved viewer sprite, so visual tests cover the viewer sprite path now
that the dev token can't upload or approve one on `/api/sprite` and `/api/sprites`.

- `server/worker.ts`: `POST /api/devtools/:channel/sprite` `{login, label, image}` and `DELETE` `{login}`, dev token
  only, for `testbot_a` to `testbot_d` only.
- `server/sprites.ts`: `seedDevSprite` checks the PNG as a viewer's send (`validateSprite`) and approves it with
  `reviewSprite`; `removeDevSprites` removes a bot's sprites as a mod's remove does.
- `server/room-routes.ts`: the room's `/dev-sprite` routes, which exist only with `DEV_TOOLS_TOKEN`.
- `scripts/devtools.ts`: `sprite <bot> <file.png> [label]`, `sprite <bot> remove`; `clean` removes the bots' sprites.
- `tests/channel.test.ts`, `tests/worker.test.ts`: a valid seed, bad PNGs and non-bots refused, refused without the
  token and off the test site, removal.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the route and the command.

The nesszer org's CodeRabbit subscription is cancelled, so a fresh reviewer agent (one that didn't write the change)
now reviews each pull request alongside CI. Findings still get fixed or answered before squash-merge.

- `AGENTS.md`, `docs/DEVELOPMENT.md`: the PR review step names the reviewer agent instead of CodeRabbit.
- `.coderabbit.yaml`: kept, marked unused.

The admin-page browser test expects six rule groups on the Rules tab: the Overlay group (the overlay switches, added
in 0.19.0) always shows.

- `tests/ui.ts`: the visible group count is 6.

## 0.21.0 - 2026-12-20

The test site's dev token no longer acts as the owner on every route. It is the owner only on `/api/dev/*`,
`/api/admin/*`, `/api/sentry/*` and `/api/assets/*`; elsewhere it signs nobody in, so it can't upload or approve a
viewer sprite, save a profile or buy.

- `server/worker.ts`: `DEV_OWNER_PATHS` limits where the token's owner identity applies.
- `tests/worker.test.ts`: the token gets 401 on `/api/sprite`, `/api/sprites`, `/api/profile` and `/api/shop`, and
  still works on `/api/admin` and `/api/dev`.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the routes the token reaches.

`bun run test:all` passes on macOS again and leaves no dev server behind.

- `tests/smoke.ts`: the demo overlay at 1920 px and size 64 shows `8/40`, the stage-width cap (1920 / (0.75 × 64)),
  not the link's `cap=50`.
- `tests/e2e-local.ts`: a command's outcome is read from the owner's `/api/admin` (never cached) instead of
  `/api/state`, which the colo keeps 2 s (local `cf dev` too), so a read right after the webhook could be the copy from
  before it and report `no_effect` or a missing `challenge_created`.
- `scripts/test-all.ts`: outside Windows the dev server runs in its own process group and the whole group is ended
  (before, only the shell was, so `cf dev` and its workerd kept port 5199); Ctrl-C and SIGTERM end it too.

Single-frame sprites (every approved viewer sprite) now move on stream instead of standing still: a walk bob and
squash, an idle breath, a lean and white flash on a strike, a tilt back on a hit, and afterimages behind a heavy
strike when `fx` is on. The overlay computes each pose from its own clock; nothing new is stored, fetched or run on
the Worker.

- `src/served/overlay-motion.ts`: `singlePose`, a pure pose for single-frame sprites on whole pixels and whole
  degrees, and the fixed `FLASH_FILTER` set so the tinted-frame cache stays bounded.
- `src/served/overlay-draw.ts`: `drawFighter` draws single-frame sprites with the pose and the afterimages;
  multi-frame characters draw as before.

## 0.20.0 - 2026-12-20

Two more overlay switches beside chat bubbles, so a streamer turns hit effects and duel sounds on the website instead
of in the OBS link: **Hit effects** (`fx=off`) and **Duel sounds** (`sound=1`), both on the "Add the overlay to OBS"
step of the Stream setup tab and on the Rules tab. Open overlays follow them from their next snapshot, with no new
link. Duel sounds is the first opt-in switch: a link that already has `sound=1` keeps its sounds even after the switch
is turned off, and turning the switch on plays them for a link that never mentioned sound.

- `src/served/switches.ts`: `overlayFx` and `overlaySound` entries, and each entry now carries its own `defaultOn`
  plus the link value that settles it, so `switchOn` covers both directions (either source off hides bubbles and
  effects; either source on plays sounds). `settingOn` is how a mod page reads an unset switch, so both tabs show the
  same state the overlay renders.
- `overlayFx` (default true) and `overlaySound` (default false) channel settings in `server/model.ts` and
  `server/game.ts`.
- `src/served/overlay-stage.ts`: the link's `fx` and `sound` values join the `switches` record instead of their own
  constants; `src/served/overlay-fx.ts` and `overlay.ts` read `switches.overlayFx` and `switches.overlaySound`, so
  turning effects off stops drawing new glows, sparks, shakes and push-ins and turning sounds off starts no new blip.

## 0.19.0 - 2026-12-20

Overlay switches: overlay features a streamer turns on or off on the website instead of in the OBS link, so the link
stays short. The first one is chat bubbles (chat messages and win taunts over fighters), until now only `bubbles=0`
in the link. The switch sits in the "Add the overlay to OBS" step of the Stream setup tab, and mods get the same
setting on the Rules tab. Open overlays follow it from their next snapshot, with no new link; an existing link with
`bubbles=0` keeps bubbles hidden.

- `src/served/switches.ts`: `OVERLAY_SWITCHES`, the one list the overlay, both mod-page tabs and the page parsers
  (`src/parse.ts`, `src/served/parse.ts`) read, and `switchOn` (either the link or the channel setting off wins).
  A new switch is one entry there plus its `DEFAULT_CONFIG` and `CONFIG_CHECKS` lines (typecheck fails if either is
  missing or extra); then the code that acts on it, its row in `docs/CONTRACTS.md` §7 and its line in `tests/ui.ts`.
- `overlayBubbles` channel setting (default true) in `server/model.ts` and `server/game.ts`.
- `src/served/overlay-stage.ts`, `overlay-sync.ts`, `overlay-duels.ts`: a live `switches` value updated from each
  snapshot; turning bubbles off clears any bubble already showing (`src/served/overlay-bubbles.ts`).

## 0.18.15 - 2026-12-18

Overlay: on a stage full at its cap, a walker no longer stands stuck for seconds between two neighbours. A walker
turned for any same-band neighbour ahead within nameplate reach, even one walking away the same way; at the cap
everyone is in reach both ways, so neighbours flipped in step and a walker between two head-on ones stood up to 6.1 s
(23 s on one of 100 seeds). Now it follows a neighbour walking away and turns only for one coming its way or standing
(knocked out, held, duelling). Longest hold on the full-stage test: 0.6 s (100 seeds: 1.2 s, none over 2 s).

- `src/served/crowd.ts`: `blocked()` takes a `walks` predicate and skips a neighbour walking away; `walkStep()`
  (turn at most every `TURN_EVERY` = 1.5 s, then walk) and `keepOnStage()` are the free walker's frame step, shared
  by `moveFighter` and the tests.
- `src/served/overlay-move.ts`: `moveFighter` calls `walkStep` and `keepOnStage`.
- `tests/crowd.test.ts`: the full-stage todo is a real test; new tests for duels on a full stage, fighters joining
  and leaving at the cap, small stages at their caps and a four-walker case, all driving `walkStep`.

Gradual production rollout from a local checkout: `node scripts/deploy.ts rollout start` uploads a version and sends
it 10% of traffic, `rollout check` runs the pinned smoke test on both versions and reads the new version's errors,
`rollout step --percent N` raises the share, `rollout promote` moves it to 100% and `rollout rollback` puts 100% back
on the previous version without a build. After a full deploy, `rollout rollback` takes `--version <uuid>` or
`--force`, and a failing `rollout check` prints that command.

- `start` runs the deploy wrapper's checks and refuses pending `changes/` fragments on production, an active split,
  a newest deployment other than the one the guard checked, and a Durable Object or Workflow export change (those
  need the full `node scripts/deploy.ts`).
- `scripts/lib/rollout.ts`: the traffic planners, now shared with `scripts/release.ts`. Raising a share keeps the
  split's version order (past 50% it used to jump to 100%), and a rollback during a split goes back to the version
  that served before it (it used to skip to the one before that).
- `scripts/logs.ts`: `--profile`, `--version <uuid>` and `--errors`.

Nothing recorded which commit was live, so deploys from parallel sessions silently undid each other. The build now
carries its version and commit, and a local deploy wrapper refuses to replace a live commit it doesn't contain.

- `cloudflare.config.ts`: `BUILD_VERSION` (package.json) and `BUILD_COMMIT` (`git rev-parse HEAD`, `-dirty` with
  local changes, `unknown` without git) as public text bindings in every mode.
- `server/build.ts`, `server/worker.ts`: `/api/health` answers `{ok, version, commit}`, values checked before they
  are echoed; `/api/dev/diagnostics` `worker.version` reads the same binding instead of a stale constant.
- `scripts/deploy.ts` (`bun run deploy:test`, `deploy:prod`, `deploy`): refuses a dirty tree, tags `main-<sha7>` or
  `branch-<sha7>`, refuses when a live version's commit is not an ancestor of HEAD unless `--force`, runs
  `bunx cf deploy` without `--secrets-file`, then waits for `/api/health` to report HEAD. Pure rules in
  `scripts/lib/deploy.ts`, tested in `tests/deploy.test.ts`.

A read-only production smoke test, `bun run test:prod`, to run after each production deploy from the deployed
commit. It checks that `/api/health` reports the expected commit and version, the main pages and their security
headers, the built-in channels, edge-cache hits on the picker and catalog, the changelog version and a static asset.

- `tests/prod-check.ts`: the checks; flags `--expect-commit`, `--expect-version`, `--no-expect` and `--version-id`
  (pins one version of a gradual deployment with `Cloudflare-Workers-Version-Overrides`).
- `scripts/lib/prod-check.ts`: `readOnlyGet`, the only request path, sends GET or HEAD only and refuses other
  origins and the dev, admin, state, live and sign-in routes; `tests/prod-check.test.ts` covers it.

The version bump moves to release time, so parallel pull requests stop conflicting on the version lines. A PR adds
one fragment file in `changes/`; `bun run release:cut` rolls every fragment into `package.json`, this file,
`changelog/index.html` and `server/release.ts`, bumps the version once and deletes the fragments (docs/LIVE_FIX.md
"Versions").

- `scripts/lib/changes.ts`: `parseFragment` (front matter `bump: patch|minor`, optional `page:` with
  `<!-- page -->` items), `nextVersion`, `cutRelease`, `consistencyProblems` (the agreement checks
  `tests/changelog.test.ts` runs on the repo and on a cut) and `pendingFragments(dir)` for a later production
  deploy guard.
- `scripts/cut-release.ts` (`bun run release:cut`, `--dry-run`, `--date YYYY-MM-DD`): refuses with no fragments or a
  dirty tree; never commits, pushes or deploys.
- `tests/changelog.test.ts`: every fragment in `changes/` parses; a minor cut with a page fragment and a patch-only
  cut both give files with no disagreement.

## 0.18.14 - 2026-12-18

The mod page says to wait and try again when clicks come too fast. Cloudflare's edge rate limit (20 requests per 10 s
per IP, docs/CONTRACTS.md §2) answers a burst with its own HTML page (429, sometimes 403) before the Worker runs; the
page read no JSON from it, so a mod saw "Too many requests right now. Try again in a minute" for a 10 s block, an
HTML 403 read as "Your access changed" when the arena reloaded, and the upload tool showed a bare "HTTP 429".

- `src/served/parse.ts` `edgeLimited`: a 403 or 429 that isn't JSON becomes `{ error: "Too many requests in a few
  seconds. Wait 10 seconds and try again", reason: "edge_rate_limited", retryAfter }` (the wait from `Retry-After`,
  1-60 s, else 10). Every Worker 403 and 429 is JSON, so those pass through as sent.
- `api()` and the upload tool's own fetch (`src/served/upload.ts`) report it as a 429 with that body. `api()` and
  `errorText` move from `src/ui.ts` to `src/api.ts` (re-exported by `src/ui.ts`), so a unit test loads them without a
  page.
- `tests/edge-limit.test.ts`: an HTML 429 and an HTML 403 give the 429 and the message; the Worker's JSON 429 and 403
  are unchanged.

## 0.18.13 - 2026-12-18

A chatter without a chosen character got `ids[random]`, so the stage often showed two of the same character or two
recolours of one silhouette (pixel adventurers, npp people, goblins, samurai, skeletons, aliens) side by side.

- New pure module `src/served/lookalikes.ts`: `LOOKALIKES` (9 recolour families, found by comparing first-frame
  alpha masks cropped to their opaque box: members differ in at most 5% of opaque pixels, the next closest pair over
  10%), `familyOf(id)` and `pickAvatar(ids, onStage, rand)` (a random id whose family has nobody on stage, else one not
  on stage, else any).
- `src/served/overlay-stage.ts` `spawn` uses `pickAvatar` against everyone on stage (`renderAvatar || avatar`) for the
  random default only; a saved chat look still wins, and a saved fighter's `renderAvatar` is applied as before.
- `src/served/overlay-sync.ts` `acceptArenaSnapshot`: the fill applies each new fighter's profile right after its
  `spawn`, so later random picks in the same batch see a registered fighter's chosen character, not its placeholder.
- `tests/lookalikes.test.ts` checks the family list against `public/assets/characters.json` and the pick's fallbacks.

## 0.18.12 - 2026-12-18

The overlay stops piling fighters on top of each other: spawns were a random x, nothing pushed overlapping fighters
apart, fighters drew in roster order, and 50 fighters at size 60 need about 50 x 44 px, more than a 1920 px stage.

- New pure module `src/served/crowd.ts`: `FIGHTER_SPACE` (0.75 of `size` per fighter), `stageFit(width, size)`,
  `openSpot(xs, left, right, rand)` (the point farthest from everyone, walls count) and `separate(list, opts)` (one
  frame of push-apart for same-lane-band pairs closer than `minGap`; fixed fighters never move).
- `src/served/overlay-stage.ts`: `spawn` places newcomers with `openSpot`; `stageCap()` is the lower of `arena.cap`
  and `stageFit(width, size)`; `makeRoom`, the snapshot fill (`overlay-sync.ts`) and the new `trimToCap()` (called
  when the cap changes and from `resize()`) use it. `arena.cap` still means the link and channel limit.
- `src/served/overlay-draw.ts`: `draw()` moves everyone first, runs `separate` on everyone not in a duel (duelists sit
  out the push, their duel zones already clear bystanders; knocked-out and held fighters are fixed; `minGap` = size x `FIGHTER_SPACE`, band `LABEL_ROW`, step `min(1, dt x 6)`), then
  draws back to front by lane. The debug status and `__arenaDebug().stageCap` show the stage cap.
- `crowd.ts` `blocked(p, others, size, band)` is `moveFighter`'s turn rule: it now counts knocked-out neighbours and
  turns at the larger of the nameplate distance and `size x FIGHTER_SPACE`, plus 12 px, so the push-apart doesn't
  hold a lone pair of walkers in place.
- `crowd.ts` `stillWalking(p, step, dt)`: after `separate`, `draw()` keeps a free fighter's walk cycle (and trail)
  only while its real speed, push included and smoothed over about 0.25 s (`Player.pace`), is at least half its walk
  speed. `moveFighter`'s answer came before the push, so on a stage full at the cap (42 at 1920 px, size 60) a
  boxed-in walker walked on the spot for up to 25 s; now it stands. It can still stand that long: a full stage has no
  slack (`tests/crowd.test.ts` keeps that as a todo test).
- `trimToCap()` drops with `dropPlayer(p, false)`, outside `droppedAt`, so chatters a narrower window or a lower
  limit sent off come back with the next snapshot once the stage holds more.
- `tests/crowd.test.ts` covers the helpers and runs `blocked`, `separate` and `stillWalking` together, also on a
  42-fighter stage; `tests/arena-browser.ts`
  checks that co-spawned fighters stand apart and that a 150 px window holds 3, then 4 again after widening.

## 0.18.11 - 2026-12-18

Elo is zero-sum: a ranked duel no longer makes a point when the rating change ends on exactly .5 (an odd `eloK` at
equal ratings, e.g. K=25 gave 1013/988).

- `server/game.ts` `finishDuel` rounds the winner's gain once (from the winner's expected score) and takes the same
  from the loser, so the result doesn't depend on who challenged; the flawless bonus is still added to the winner
  after. The overlay demo (`src/served/overlay-demo.ts`) rounds the same way.
- `tests/game.test.ts`: K=25 at equal ratings gives 1013/987 whether the challenger or the accepter wins, and a loop
  over K and rating gaps checks the deltas sum to 0 and that a winner gains the same whichever side challenged; a
  flawless quick win at K=25 gives 1016/987.

## 0.18.10 - 2026-12-18

Tooling: `tests/arena-browser.ts` no longer fails on a busy machine because of fixed waits.

- The bystander check waited 3 s and then read Cy's position. The overlay caps each frame's step at 50 ms, so below
  20 fps fighters walk slower than the clock (at 10-20 fps Cy needed more than 3 s to clear the duel). The test now
  sums the same capped step in the page and gives Cy 4 s of it to stand more than 215 px from the meeting point, so
  idle wandering can't pass for the walk-out rule.
- The KO hold check waited 1.5 s after a screenshot, and a slow screenshot could push the read past the 2.5 s hold.
  The read now happens 1.5 s after the duel's result time, timed in the page and started before the screenshot.
- The duel screenshot now runs while the test watches for the next 1 s die instead of before it, and the wait for
  the finisher's 4 s KO allows 5 s instead of 2 s.

## 0.18.9 - 2026-12-17

Rank resets clear the saved loss run.

- `server/channel.ts` `advance`: the `resetRank`, `resetAllRanks` and `restoreRank` profile updates also set
  `loss_streak = 0`. Before, only the on-stage fighter's `lossStreak` was cleared, so the next chat line reloaded the
  old run from the profile row (and a fighter off stage kept it), and comeback sync kept favouring them.
- Tests in `tests/channel.test.ts`; docs: `docs/CONTRACTS.md`, `docs/DUELS.md`.

## 0.18.8 - 2026-12-17

Fix: an HP duel's idle timeout no longer changes under it when a mod edits `inactivityMs` mid-fight.

- `server/model.ts` `duelInactivityMs`: the duel's start rules (`duel.rules.inactivityMs`), else the channel config.
  `expireState` cancels on it and `alarmDue` in `server/channel.ts` wakes on it. Before, the cancel read the current
  config: raising the timeout made the alarm fire at the old deadline, cancel nothing, and re-arm 1 ms out until the new
  one passed (back-to-back Durable Object alarms and log lines for up to 10 minutes); lowering it left the duel open.
- `src/admin/arena.ts`: the mod page's countdown calls the same helper.
- Tests in `tests/game.test.ts`, `tests/channel.test.ts` and `tests/browser-parse.test.ts`; `docs/CONTRACTS.md` §6
  and `docs/DUELS.md` (a balance change applies from the next duel).

## 0.18.7 - 2026-12-17

Tooling: faster commits. Nothing players or streamers see.

- `.githooks/pre-commit` runs gitleaks and the new `bun run check:fast` (format, lint, types) instead of the full `bun run check`; `check` is now `check:fast` plus `test:unit`.
- `.githooks/pre-push` runs `bun run test:unit` after the gitleaks scan (skipped when the push only deletes refs), with every `GIT_*` variable removed from the tests' env so a test's `git init` can't rewrite this repo's config (the tests also strip them themselves since 0.18.6). CI still runs the full `bun run check`.
- The pre-commit gitleaks hint names `brew install gitleaks` for macOS next to winget.
- `package.json` (and the `bun.lock` root workspace) is named `pixfray` instead of `mini-chat`. Cookie names, the EventSub HMAC label, Worker names and storage keys keep `mini`.

## 0.18.6 - 2026-12-17

Tooling: the unit tests no longer damage the repo when the pre-commit hook runs them from a linked worktree.

- `tests/strict-check.test.ts` ran `git init` and `scripts/strict-check.ts` in a scratch folder with the hook's
  `GIT_DIR` and `GIT_INDEX_FILE` still set. From a linked worktree, `git init` re-initialized the real repo instead
  and wrote `core.bare = true` into its config, so `git status` failed until it was set back. Both calls now get an
  env without `GIT_*` (`gitFreeEnv`), and a new test runs the scenario with a hook's env against a throwaway repo
  and checks its config is unchanged.
- Docs: `docs/DEVELOPMENT.md`.

## 0.18.0 - 2026-11-29

Fight the PixFray bot: `!fight @<bot login>` starts an instant, unrated duel against the bot in chat.

- `server/game.ts` `botFight`: no accept step, `unrated: "bot"`, settled at once. `BOT_FIGHT_COOLDOWN_MS` (30 s) and the channel's `rematchDelayMs`, whichever is longer, space each viewer's bot fights (`bot_cooldown`); `bot_busy` waits while the bot's last replay plays on stream.
- The bot is a fixed fighter (`ensureBotFighter`, `Player.bot`): never knocked out, no saved profile, never in `!ranks` or the leaderboard.
- `server/room-bot.ts`: `!fight` and `!challenge` at the bot start a bot fight, and `botFighter` is sent with each command on a bot channel (`CommandEvent` in `server/model.ts`). `!give @bot` still refuses.
- `server/replies.ts`: `bot_cooldown` and `bot_busy` reply lines, and the unrated text "Just for fun (PixFray bot): no Elo or dollars.".
- Docs: `docs/DUELS.md` and `docs/CONTRACTS.md`.

## 0.17.0 - 2026-11-28

StreamElements retired: the PixFray bot is the only chat source.

- Fixed command words (`BOT_WORDS` in `server/replies.ts`, renamed from `server/streamelements.ts`); custom names,
  `botNames` and the `setSeNames` admin action are gone. Hidden aliases `!challenge`, `!duel`, `!top`, `!pay` stay.
- Removed `/api/se`, the room's `/se` and `/se-admin` routes, `SE_ONLY`, `SE_SUBSCRIPTION_ID`, the
  `useStreamElements`, `rotateSeKey` and `setDuelModuleOff` admin actions, and the SE fields of the admin snapshot,
  owner progress and export. `connectChat` on a site without `CHAT_BOT` serves only the default channel.
- Rooms run `DROP TABLE IF EXISTS se_settings`; old exports and backups with `se_settings` or `streamelements` still
  parse (the keys are ignored); no backup is written back into a room.
- Mod page, owner page, `/start/`, intro and home page lose their SE copy; `devtools --via se` and the SE steps of
  `scripts/live-chat-e2e.ts` are gone; docs updated (`SELF_HOSTING.md`: without the bot only the default channel connects chat).
- The ignored chat-bot logins (streamelements, nightbot, moobot, fossabot) stay, so their lines never start duels.

## 0.16.1 - 2026-11-28

Accept hint, CI on pull requests, an iMac test script, and the comeback-sync numbers measured again.

- `server/streamelements.ts` `seReplyText` `target_required`: when a pending, unexpired challenge names the viewer as
  `b`, a bare `!fight` replies "@viewer, type !accept to fight X or !decline to back out." It still never accepts.
- `.github/workflows/ci.yml`: also runs on pull requests into `main` (about 1 minute a run).
- `scripts/imac-test.sh`: bundles the branch, detaches the iMac repo at it and runs `bun run check` and `test:all`.
- `docs/DUELS.md`: comeback-sync margins with the 0.15.0 spread, 10,000 duels each: 69% at 10, 63% at 6, 58% at 4,
  50% at 0 (`../../work/balance-2026-11-28/sim5.mjs`). `!give` leads the dollars line.

## 0.16.0 - 2026-11-28

Bot words: on PixFray-bot channels `!fight @name` challenges and `!accept` accepts.

- `server/streamelements.ts` `botNames`: challenge defaults to `!fight`, accept to `!accept`, resolved together so they never match. `server/room-bot.ts` `BOT_ALIASES`: `!challenge` is the hidden alias now, and `!accept` is no longer one. `server/game.ts` `parseGameCommand`: `!fight` parses as a challenge, so a bare `!fight` returns null.
- StreamElements channels keep `!challenge` and `!fight` (`DEFAULT_SE_NAMES` unchanged).

## 0.15.0 - 2026-11-27

Blow spread: quick-duel damage varies by up to 20% either way.

- `server/game.ts` `settleQuickDuel`: each blow is multiplied by `1 + 0.2 * (2u - 1)`, `u` from a new roll slot 5
  (`SLOT.spread`), before power and guard. Sudden death still takes all remaining HP. `QUICK_ROLLS` (6 slots of 24)
  sizes the rolls `server/room-bot.ts` sends; a duel with fewer rolls falls back to the seeded hash, as before.
- Why: with fixed blows, power 1-4 changed no outcome, guard and vitality gave all their gain at level 1, and pets
  added up to 8 points of win rate. At 20% spread every level moves the odds, the best 10-point build falls from
  73.5% to 69.2% against a fresh fighter, and a fresh duel stays 50/50 (5,000 duels per side; scripts and results
  in `../../work/balance-2026-11-27/`, sim4). Duels get about 0.3 swings (0.6 s) longer on average.
- `src/served/overlay-demo.ts` uses the same spread; `docs/DUELS.md` and the home page rules say so.
- README and `/start/`: the StreamElements note fits bot-first sign-up, and the sign-up step lists all 14 commands.
- Tests: `quickWith` pins slot 5 at 0.5 so exact-HP tests keep plain blows; a new test checks 27 / 34 / 41.

## 0.14.1 - 2026-11-27

- `!charac` lists waiting sprites in send order even when two land in the same millisecond: `server/sprites.ts`
  breaks a `created_at` tie on `rowid` instead of the random `id`. This was the intermittent
  `!charac: mods list, approve...` test failure; the test now forces the tie.

## 0.14.0 - 2026-11-27

Comeback sync: level sync tightens for a fighter on a run of rated losses.

- `server/upgrades.ts`: `syncMargin(lossStreak)` gives 10, 10, 6, 4, then 0 points for 0 to 4+ losses in a row;
  `syncPair` takes both fighters' runs and trims each side by the other's margin. `server/game.ts` `duelStats`
  passes them in.
- `server/game.ts`: a rated duel resets the winner's `lossStreak` and adds one to the loser's; unrated duels leave it.
  `resetRank`, `restoreRank` and `resetAllRanks` clear it.
- Profiles: new `loss_streak` column, read by `normalizeProfileRow`; `upsertProfile` keeps the stored value when the
  write carries none (a website save).
- Hidden on purpose: `publicState` drops `lossStreak` from players, and nothing in chat or on the site mentions it.
  The home page now says sync closes the gap to "10 or less".
- Why: the strongest legal build won 73% against a fresh fighter, so weak players could lose 5 in a row about 1 time
  in 5. Simulation scripts and the plan are in `../../work/balance-2026-11-27/`.

## 0.13.3 - 2026-11-27

Low-severity fixes from the full-repo review, and cheaper CI.

- Admin page: `?bot=allowed` (back from allowing the bot, or a sign-up with `channel:bot`) no longer posts
  `connectChat` on load. It highlights and focuses **Connect chat** with a status line; the click connects. Before,
  anyone could send a mod a link that reconnected chat or moved a StreamElements channel to the bot.
- EventSub: `slimEvent` carries `source_broadcaster_user_id`, and a Shared Chat message typed in another channel never
  counts as `mod`, whatever its badges. Mod and broadcaster rights in `server/room-bot.ts` come only from `mod` or the
  channel's own broadcaster id, so nothing else needed changing.
- GitHub Actions in `ci.yml` and `deploy.yml` are pinned by commit (checkout v4.4.0, setup-node v4.4.0, setup-bun
  v2.2.0).
- CI runs only when started by hand (`gh workflow run ci.yml --ref <branch>`), in one job with the secret scan folded
  in, and a newer run cancels the older one. The repo is private, so Actions minutes are metered; the pre-commit hook
  and the deploy workflow's check job still run `bun run check`.
- Checked, unchanged: the per-user write limit fails open only on an AuthStore error; its key is the signed-in Twitch
  user id and its body is constant, so no request value reaches it.

## 0.13.2 - 2026-11-27

- Channel gate (`server/worker.ts`): a channel the owner turned off, or a sign-up held for review (`pausedBy: "owner"`),
  keeps only `access`, GET `admin`, the public GET lists and the viewer's own reads. Admin writes, chat connect,
  StreamElements key changes, asset, pet and sprite uploads and deletes, and public image bytes now get 403
  `owner_off`. Before, those routes stayed open, so an unapproved or owner-banned account could still change rules,
  upload images served from the site and connect chat. The site owner is exempt; a broadcaster's own off switch is
  unchanged. New helper `ownerTurnedOff` in `server/channels.ts`.

## 0.13.1 - 2026-11-26

Security fixes from a full-repo review.

- Admin actions: `parseAdminBody` accepts only an exact action name (1 to 32 ASCII letters) and the reducer no longer
  trims it. A moderator could send `"restoreRank "` or `" resetAllRanks"` past the Worker's exact-match role gates
  and run the owner-only rank restore or the broadcaster-only rank reset.
- Live sockets: only the first 8 `role=overlay` sockets in a room are protected from the 200-socket eviction; extra
  ones connect as ordinary viewer sockets. Before, anyone could fill a room with self-declared overlays and lock out
  viewers and the streamer's OBS source. Strangers can still take the 8 protected slots first.
- Developer API: the test site's dev token gets 403 `owner_session_required` on `code/save` and `deploy`, so a leaked
  token can't ship its own code to the test Worker if `GITHUB_TOKEN` is ever set there.
- Duels: `normalizeUsername` in `server/game.ts` strips `@` before the 25-character cut, so `!duel @` plus a
  25-character login targets that login, not its 24-character prefix.

## 0.13.0 - 2026-11-26

- `!charac` in chat (PixFray bot channels): mods list waiting viewer sprites and approve (with an optional rename),
  reject or remove them by login. The review moved out of the `/sprites/review` route into `reviewSprite` in
  `server/sprites.ts`, and the fighter hooks into `spriteHooks` in `server/room-routes.ts`, so chat and the mod page
  share one path. `cleanLabel` is shared with `validateSprite`.

## 0.12.2 - 2026-11-26

- Phones: a section link opened from Ranks or Rules (for example `#upgrades`) landed under the fighter bar, because
  `scroll-padding-top` was set only by a `ResizeObserver`, which reports a frame after `showTab` shows the stage and
  scrolls. `showTab` now runs the same `syncStuck` before it scrolls. `tests/ui.ts` takes that path, so it fails every
  time without the fix instead of 3 runs in 4.

## 0.12.1 - 2026-11-26

- The GitHub repository is private. Removed the open-source claims and the GitHub link from /start, /intro,
  /changelog, the /play/ search note, src/start.ts sign-up problems, README.md and docs/STREAMER_SETUP.md.

## 0.12.0 - 2026-10-20

- Channel point redemptions add to a new `profiles.style_dollars` balance instead of `dollars` (server/points.ts).
  `buy` in `server/channel.ts` spends style dollars first on hats, cosmetics and slots and never on pets; `give` and
  `giftDollars` stay on `dollars`. `!wallet`, the profile, the shop result and the export carry it; the public
  leaderboard strips it.
- Test site: `POST /api/devtools/:channel/style` and `scripts/devtools.ts style <bot> <amount>`.

## 0.11.0 - 2026-10-20

- Channel point rewards section on the mod page's Stream setup tab (`renderPoints` in `src/admin.ts`): the
  broadcaster or owner allows the points permission, adds and deletes rewards; mods read rewards and redemptions.
- `GET /api/admin/:channel` returns `pointsReady`, read from the scopes sealed with the stored broadcaster token.

## 0.10.0 - 2026-10-20

- `!changelog` bot and StreamElements command (`changelog` action, a read action). Its line comes from `LATEST_RELEASE`
  in `server/release.ts`; `tests/changelog.test.ts` keeps it equal to the page's newest release.

## 0.9.0 - 2026-10-20

- Level sync: `syncPair` in `server/upgrades.ts` (`SYNC_MARGIN` 10) and `duelStats` in `server/game.ts`, used for
  `duel.maxHp`, quick-duel swings and HP-fight blows.
- Every third ranked loss is an upgrade point (`LOSSES_PER_POINT`). `pointsFor`, `effectiveStats`, `validStats` and
  `upgradeRules` take one `Earned` object instead of separate wins and bonus arguments.

## 0.8.1 - 2026-10-20

- The changelog splits in two: `/changelog/` keeps only what players and streamers notice, and this file holds code
  notes for every release. `tests/changelog.test.ts` checks both against `package.json` (#45).

## 0.8.0 - 2026-10-20

- Channel point backend: the `channel.channel_points_custom_reward_redemption.add` EventSub subscription,
  `createPointReward` and `deletePointReward` admin actions (broadcaster only), idempotent grants and refunds keyed
  by redemption ID, and a per-room redemption log in `server/points.ts` (#43).
- Debug tracing: alarm, duel and chat logs, daily room counters, and `scripts/logs.ts` to read them (#42).
- `/changelog/` page, with `package.json` `version` as the version source (#44).
- `tests/ui.ts` mock config gains `pairRankedPerStream`, missing since #40.

## 0.7.1 - 2026-10-16

- The room tick dropped expired rematch locks without marking the state changed, so the alarm re-armed itself about 8
  times a second (164k alarms in 7 days). Expired locks are now saved (#41).

## 0.7.0 - 2026-10-15

- Upgrade cost model with level costs, stat ceilings and presets in `server/upgrades.ts` (#34, #35, #36).
- The sprite subject finder and background removal run in a Web Worker (#37, #38).
- The bot e2e runs on staging again, room routes are awaited, and shop answers are parsed before use (#39).
- `pairRankedPerStream` config and the live-only ranked check (#40).

## 0.6.2 - 2026-10-12

- Strict TypeScript port of the server, pages, overlay modules, tests, scripts and build config (#11, #16 to #24, #27,
  #28, #31 to #33). `bun run port-check` proves a port PR changes no runtime code.
- Requests, outside answers, stored data and what the browser receives are parsed at the boundary (#25, #29, #30).
- The owner editor refuses config saves (#9, #13); the deploy check job runs without the Cloudflare token (#14);
  rollbacks deploy only from the base branch (#15); `DEV_TOOLS_TOKEN` lives only in the test secrets (#8); pinned
  `@types/three` (#10); stale tests removed (#12).

## 0.6.1 - 2026-10-09

- Changes land by pull request with review (#1); dependency audit and a `sharp` pin (#2).
- Rank history per channel and an owner-only `restoreRank` action (#4 to #6).
- Daily backups of every channel into D1, kept 90 days, with point-in-time restore (#7).
- oxfmt, oxlint and tsc in `bun run check`; CI on every push with gitleaks; pre-commit hooks.

## 0.6.0 - 2026-10-07

- Open-source prep: everything reads `site.config.js`, secrets moved to `~/.pixfray`, gitleaks config, Bun for
  scripts, AGENTS.md and DESIGN.md.
- Hardening: HSTS and a script CSP, durable EventSub dedupe, the public health check says only ok.
- Overlay modules versioned per deploy (`?v=` hash), hashed bundles cached for a year, `/api/picker`.
- The live chat e2e follows the bot account.

## 0.5.0 - 2026-10-06

- Self-hosting from one `site.config.js` (owner, channels, Workers, domains, bot).
- The owner page releases from a local checkout.
- `priceSchema` 2 migration for the shop price cut.
- Channel export through the dev token.

## 0.4.0 - 2026-10-05

- Main site moved to pixfray.xyz and staging to staging.pixfray.xyz.
- The bot reads chat through EventSub and replies through Helix, with 429 retry; a staging debug bot.
- Baked scroll stills for the redesign, and browser tests on the GPU.

## 0.3.0 - 2026-10-04

- Live Twitch chat e2e loop (`bun run test:live`).
- Edge rate limit of 20 requests per 10 seconds.
- Saved-look lookups retry once.

## 0.2.0 - 2026-10-02

- Workers Logs with query strings redacted.
- Security headers and socket caps.
- A re-runnable build script for the CC0 characters.
- Overlay settings come from the server, and overlays reload on deploy.

## 0.1.0 - 2026-10-01

- One Cloudflare Worker with a SQLite Durable Object per channel.
- Twitch EventSub webhooks replace the local chat relay; StreamElements as a second command source.
- Test-site dev tools, command logging, and an overlay clock skew fix.
