# mini-chat contracts

This file is for every lane that builds against the backend. If it disagrees with the code, the code
wins; report the difference to Lane A. `nesszerra` and `miolafff` are built in and always on. Any other
streamer turns on their own channel by signing in on `/start/` (section 2a). A channel that isn't set up returns 403
`{error, off:"not_enabled"}`; a channel that is turned off returns 403 `{error, off:"paused"}` on
every route except `access`, `admin`, `leaderboard`, `catalog`, `assets`, `pets` and a GET of `shop` or
`profile`, so its streamer and mods can still sign in and turn it back on, and viewers still see their saved
fighter (saving and buying stay closed).
A channel the owner turned off, or one held for review (`pausedBy: owner`), is closed to everything except `access`,
a GET of `admin`, `leaderboard`, `catalog`, `shop` or `profile`, and a GET of the `assets`, `pets` or `sprites` list
(no id). Its admin writes, uploads, and the public asset, pet and sprite image GETs return 403
`{error, reason:"owner_off", off:"paused"}`. The site owner is not refused: the owner's switch on `/api/admin` and
`/api/dev/channels` still turns the channel on.

## 1. Conventions

- JSON responses carry `Cache-Control: no-store`. Errors look like `{ "error": "<message>" }`.
  Game errors also include `reason` (a snake_case code, listed in section 6).
- Mutations (`POST`, `DELETE`, ...) must send `Origin` equal to the site origin, or they get 403.
  The exceptions are `POST /api/eventsub`, which Twitch calls (its HMAC signature authenticates it), and the
  test site's dev-token requests (`Authorization: Bearer`, docs/DEVTOOLS.md); a Bearer that doesn't match gets
  401 `{error:"Invalid dev token"}`. On `/api/dev/*`, `/api/admin/*` and `/api/assets/*` writes the token may do
  only what the test-site scripts use (docs/DEVTOOLS.md lists them; on `/api/assets/*` that is `POST` and `DELETE`);
  anything else gets 403 `{error, reason:"dev_token_not_allowed"}`. The token is the owner only on `/api/dev/*`,
  `/api/admin/*` and `/api/assets/*` (and opens `/api/devtools/*`); on any other route it signs nobody in, so
  `/api/sentry`, `/api/feedback`, `/api/sprite`, `/api/sprites`, `/api/profile` and `/api/shop` answer it as a signed-out caller (401).
- Request bodies must be a JSON object. Malformed JSON, `null` or an array returns 400; a body
  over the route's limit returns 413.
- Routes whose body goes through server/parse.ts check the type of each field they read before using it. A field of the
  wrong type (a number for `action`, an array for `color`, a string for a boolean) returns 400 `invalid_body`, or the
  route's own code where the rows below name one, instead of being coerced or crashing the room. An optional field may
  still be left out. The room's internal routes check the bodies the Worker sends the same way and answer 400
  `invalid_body` in that route's own error shape (`invalid_profile` on `/profile`, the sprite codes on `/sprites*`).
- Outside answers and stored data go through server/parse.ts too: Twitch OAuth and Helix answers (server/auth.ts), the
  AuthStore channel registry (`listRecords`), GitHub and Cloudflare REST answers (server/developer.ts),
  `CHANNEL_ORIGINS`, daily backups and custom character `meta`. One that is not JSON, or has a field of the wrong type
  or missing, gets the error that route already gives when that upstream fails (the rows below), never a crash or a
  coerced value. A valid answer behaves as before. Exports made before StreamElements was retired still import: the streamelements and se_settings keys are ignored (tests/parse.test.ts).
- Auth uses the `__Host-mini_session` cookie (HttpOnly; Secure; SameSite=Lax; Path=/; no Domain, so another
  pixfray.xyz host such as staging can't set it), set by `/auth/callback`, or for a sign-up by
  `POST /auth/confirm`. It and its AuthStore `session:<hash>` record
  last 30 days (`SESSION_S` in server/auth.ts), so viewers stay signed in between streams; signing out ends it and
  clears both names. Only a cookie named exactly `__Host-mini_session` counts, when reading the session and when signing
  out: one whose name ends in it (`xmini_session`) is ignored. Until 2027-01-07 the old name `mini_session` is still
  read when the new one is absent, and the Worker's answer to a page request with such a signed-in cookie moves it to
  `__Host-mini_session` (same value, the session's remaining lifetime) and clears `mini_session`; API and `/auth/`
  answers, WebSocket upgrades and `Cache-Control: public`
  answers and the sign-in and sign-out answers are skipped, so in practice the page's first `/api` call does it.
- The session record is `{user, createdAt, signedInAt, verifiedAt?, gen}`. `signedInAt` is when the Twitch sign-in finished (for
  a sign-up too, however long the question then waited);
  `verifiedAt` is set to the same time only when that sign-in was one Twitch made the person approve again (`/auth/login?fresh=1`, or a sign-up; the `verify` flag is sealed in the OAuth state, so the client cannot set it). The owner's production-changing `/api/dev` routes, and a restore's POST, need `verifiedAt` within the last 10 minutes (`FRESH_MS`); a session without it gets 403 `fresh_login_required`, including one whose sign-in Twitch skipped the approval for. `gen` is the
  account's `sessgen:<id>` = `{gen}` at sign-in (0 when there is none). "Sign out everywhere" sets `sessgen` to the
  current time for 60 days, and AuthStore answers a session whose `gen` is lower as missing, in the same read, so
  every older session of that account ends. A record from before these fields (`{user, createdAt}`) stays signed
  in, is never fresh, and counts as generation 0.
- Every response carries `Strict-Transport-Security: max-age=31536000; includeSubDomains` on https. Pages get a
  Content-Security-Policy with `script-src 'self'` plus Cloudflare's Web Analytics beacon (no inline script, no eval), `form-action 'self'`
  (no page posts a form; sign-in uses links) and `frame-ancestors 'none'`; the overlay
  has the same without the beacon, `form-action` or `frame-ancestors` (OBS and the mod page's preview load it), and sends `Cache-Control: no-transform` so
  Cloudflare doesn't inject the beacon there. `/api/*` and `/auth/*` get a policy that
  allows nothing. The policies live in server/security.ts and are repeated in `public/_headers` (a test keeps them equal).
- Writes (POST/PUT/DELETE on `/api/profile`, `/api/shop`, `/api/assets`, `/api/pets`, `/api/sprite`, `/api/sprites`, `/api/admin`) are limited per signed-in user across all channels (server/ratelimit.ts). The minute limit (30) is checked first; only a write it lets through takes one from a daily total. Viewer writes share a total of 300 a day (key `w:<user id>`); `/api/admin` writes have their own total of 1000 a day (key `wa:<user id>`). An account past its admin total can always turn PixFray off, and back on 5 times that day (`RESUMES_PAST_TOTAL`, key `resumeChannel:<user id>`). Days are UTC and reset at 00:00 UTC. On Cloudflare the `WRITE_LIMIT` Workers rate limiter binding counts the minute (key `w:<user id>`, no Durable Object request); its count is per Cloudflare location and approximate, so a user whose writes reach several locations, or a fast burst, can get a few more than 30 through.
  Without the binding (local servers), or when it throws, a sliding window in an AuthStore rate-limit shard counts the minute exactly. The daily totals always count in an AuthStore rate-limit shard.
  Over a limit: 429 `{error, reason, retryAfter}` plus a `Retry-After` header (seconds). Reasons: `rate_limited` (the minute; 60 from the binding, which doesn't say when its window ends) and `daily_limit` (the day; seconds to the 00:00 UTC that ends the counted day). Refused writes write no game rows. Reads and dev-token requests are not counted. If the minute limit can't count, the write goes through; if the daily shard is unreachable, the write goes through with a console warning.
- Sign-ins: each account may complete 50 sign-ins a UTC day (key `signin:<user id>`, `signInLimited` in server/ratelimit.ts), checked in the `/auth` callback before anything is recorded; a sign-in that fails at a later step still counts. Past it, 10 more a day (`RENEWALS_PAST_TOTAL`, key `renewal:<user id>`) still go through for the site owner and for the links that reconnect Twitch, mod access, points or the bot (`connect=1`, `connect=mods|points|bot`, `bot=1`). Over that, the callback answers 429 with `You've signed in 50 times today...` as its error, sets no cookie and writes no rows. The refusal's log line carries reason `sign_in_limit`; the response body carries only `error`. If the shard is unreachable, sign-in goes through with a console warning.
- Platform keys (server/platforms.ts): Twitch keeps its bare lowercase login as the channel key (`nesszerra`) and its bare numeric user id; every other platform uses `<platform>:<slug>` channel keys (`kick:demo_ch`, slug `[a-z0-9_-]{3,40}`) and `<platform>:<nativeId>` user ids (`kick:123`). A channel route's channel may be either form (`CHANNEL_KEY_PATTERN` in server/worker.ts); the room, AuthStore records (`channel:<key>`, `broadcaster:<key>`, `mod:<key>:<id>`), overlays and OBS URLs use the canonical key. `ENABLED_PLATFORMS` (comma list or JSON array) switches non-Twitch platforms on; Twitch is always on, and a disabled platform's channel routes answer 403 `{error, off:"not_enabled"}`. A session from one platform never manages or writes another platform's channel, even with the same login or id; the site owner (Twitch only) still manages every channel. Non-Twitch channels skip Twitch Helix moderator and account-age checks (`PLATFORM_CAPS`). Chat send, subscription checks, live lookups and account-age lookups go through the channel platform's `ChatAdapter` (`server/chat-adapter.ts`); a platform without an operation degrades safely (no Twitch call), and chat connect/disconnect without one refuses with a clear error. Platform login rules live in `platformLoginSource`/`platformLoginPattern` (`server/platforms.ts`): Twitch stays `[a-z0-9_]{1,25}`, Kick allows hyphens (and up to 40 characters) in usernames and chat targets. The local bridge webhook (server/ingest.ts, §2 `POST /api/ingest/:channel`) accepts Twitch keys and enabled non-Twitch keys, normalizes bridge user ids as `yt:` (youtube), `tt:` (tiktok), `rumble:` or `bridge:` and rejects `kick:`/`twitch:` prefixes so they cannot collide with platform users.
- Roles come from `GET /api/access/:channel`: `owner` (the nesszerra account: its Twitch id must equal
  `OWNER_TWITCH_ID` when that binding is set, otherwise the `owner:nesszerra` record), `broadcaster` (the
  channel's own account: same login and same Twitch id, see 2a), `moderator` (Helix moderator check, needs the stored broadcaster token) and
  `canManage = owner || broadcaster || moderator`. A moderator verdict Twitch confirmed is kept for 60 seconds from the check (`mod:<channel>:<user id>`), and the next check in that minute answers without Twitch. The answer does not wait for the verdict to be written; a failed write is reported like any Worker error, and the next check asks Twitch again. Twitch is still asked before any answer that is not kept. After Twitch answers 429 to a moderator lookup on a channel's token, that isolate makes no new lookups for that channel until the `Ratelimit-Reset` time (at most 60 seconds ahead, 5 seconds when the header is missing or unreadable); during that window the check fails with "Current moderator role cannot be verified". A kept `mod:` answer is still used, and the owner and the broadcaster never wait on a lookup.
- Unknown errors return 503 `{error:"Service unavailable; check owner diagnostics"}` and are
  logged for the developer page. That includes an error inside `/auth/*` (AuthStore down during sign-out, say).

## 2. HTTP routes

Pages (server/worker.ts `page()`): `/` and `/index.html` without `?channel=` serve the 3D arena home page
(start/index.html) with `START_CSP`; `/start/` (and `/start/index.html`) with `?confirm=`, `?error=` or `?switch=` serves
the dedicated full-screen onboarding screen (start/onboarding/index.html) with `START_CSP`, while bare `/start/` counts in
`opensStart` and 302-redirects to `/` keeping its other query parameters (`/start` goes to `/start/` with a 301, and
`/start/onboarding/` redirects to `/` or `/start/` with an onboarding query); `/?channel=x` serves that channel's fighter page
(index.html) with `PAGE_CSP`; `/play/` serves the example duel and channel picker (intro/index.html) with `PAGE_CSP`
(`/play/?channel=x` moves to `/?channel=x`, `/play` to `/play/`); `/changelog/` is the release notes
(changelog/index.html, static, game changes only; its subtitle names `package.json` `version`, and each release on it has
a `CHANGELOG.md` heading with the same date, whose newest equals `package.json`, checked by tests/changelog.test.ts);
`/terms/` is the plain-language terms page (terms/index.html, static, linked next to Privacy in every footer): who can use PixFray, art and names that are not allowed, what can be removed, no guarantees, and no tie to Twitch. It shows `Version <YYYY-MM-DD>` from the single `TERMS_VERSION` constant in server/terms.ts, substituted as `%TERMS_VERSION%` by vite.config.ts, so the page and the server cannot differ. `%SITE_EMAIL%` is the owner's contact email from site.config.js.

`/privacy/` is the plain-language privacy page (privacy/index.html, static; `%SITE_OWNER%` names the owner from site.config.js). It also says the first tap on the fighter page's sprite maker downloads the cutout model from Google's storage.googleapis.com, which sees the viewer's IP address, and that viewers who never tap download nothing from it; and under "Adding a walk" that ticking Add a walk and tapping your character downloads a pose model from storage.googleapis.com (which sees the viewer's IP address; viewers who never tick it download nothing for it), that the browser finds the pose itself, and that walk frames are stored with the sprite for moderators and shown on stream once approved. It also says that `!feedback` (or `!suggest`) messages are saved with the Twitch login and account id and sent to the site owner, and that Cloudflare's request log keeps a visit's IP address, rough location, browser, address, referring page and time for seven days. It also lists streamer terms agreements: when a broadcaster agreed to the terms, which version they agreed to, and their Twitch account id and login name, kept for about 20 years as the record of what was agreed, even if the channel is removed from PixFray.

`/stream-avatars-alternative/` is a static comparison page (`stream-avatars-alternative/index.html`), linked from `/start/` and listed in the sitemap. Its clip, `/assets/clips/*`, goes through the Worker (`server/clips.ts`): one byte range gets 206, a range outside the file 416, anything else the whole file.
The home page's one-minute video plays from `site.config.js` `media` (a public R2 bucket, too big for the site's own files) and loads only on press; its poster loads once the video is within about a screen (a `<noscript>` copy keeps it without JavaScript); `START_CSP` alone allows that origin in `media-src`.
`/intro/` moves to `/` (301).
`/o/<channel>` and `/o/<channel>/` are static 302 redirects straight to `/overlay?channel=<channel>&arena=1` in one hop, declared in `public/_redirects` (not in `runWorkerFirst`, so the assets layer answers with no Worker request); `/o/<channel>/<key>` redirects to `/overlay?channel=<channel>&arena=1&key=<key>` the same way. `public/_headers` gives `/o/*` `X-Robots-Tag: noindex, nofollow` so the short links stay out of search results, while `/overlay*` keeps the overlay's CSP, noindex and cache headers. A query string on `/o/<channel>` is dropped because the destination carries its own query string.
`/admin/` without `?channel=` sends a signed-in streamer whose own channel is set up (on or turned off) and who can manage
it to `/admin/?channel=<their login>` (302); anyone else
gets the page, which offers sign-in or `/start`.
`/admin/?channel=<login>` is the mod controls page: five tabs, kept in the URL hash. The last four are layered into
sections behind one shared switcher (`mountSections()` in `src/admin/sections.ts`, styled in `src/admin/sections.css`;
`.sec-layout` > `.sec-nav` > `.sec-link`, one `.sec-pane[data-section]` shown at a time — DESIGN.md §8), and the hash
is `#<tab>/<section>`: Players `#players/ranks|gift|pair|crown`, Rules `#rules/duels|ranking|checkins|dollars|shop|history`,
Characters `#characters/review|custom|pets` and Stream setup `#chat/steps|chat|commands|rewards|help`. Control room
keeps its bare `#live` and is not layered. The section is client-side only: it changes no route, no payload and no
permission, and adds no request. A bare tab hash, or a section name that tab doesn't have, opens that tab at its first
visible section, so `#players`, `#rules`, `#characters`, `#chat` and `#live` links and the sign-in redirects that come
back to `#chat` keep working (the page opens the section the query flag is about: Setup steps for a bot join or mod
access, Channel points for the points grant, Chat connection when the bot is allowed). Returning to a tab in one visit
reopens the section last used there, a live snapshot or a reload never closes the open section or moves focus, and a
half-typed edit survives a redraw in an open or a closed section. A section whose controls are hidden for this channel
or this role (the chat connection box without a bot, Chat commands until the bot is in chat, Channel points on a
channel with no points, "Turn PixFray off" and "Test !daily while offline" for a mod) is hidden from the switcher too;
if the open one becomes hidden, the first visible section opens. Stream setup's last section, **Help & power**
(`#chat/help`), holds "If something doesn't work", "Test !daily while offline" and "Turn PixFray off".
`src/intro/back.ts` rewrites `[data-pick]` buttons on `/`, `/start/`
and `/play/` to say "Back to <channel>" when the fighter page stored one in this browser (`localStorage`
`pixfray:channel`). Pages on the staging and test hosts also
send `X-Robots-Tag: noindex, nofollow`. Hashed bundles under `/assets/build/`, with the built pages' design
sheet and the owner page's own (vite.config.ts `hashed-design`), are cached for a year (`immutable`); `/dashboard.css`
and `/dev.css` keep their fixed names too, for the not-found page and pages already open;
the character sprite sheets (`/assets/<name>.png`, one path segment, so never `/assets/build/`), their idle pictures
(`/assets/idle/<name>.png`), tile pictures (`/assets/thumb/<id>.webp`), the page font (`/assets/fonts/`), home stills
(`/assets/home/`) and scene pictures (`/assets/scene/`) for a day plus a week of `stale-while-revalidate`, and
`/assets/characters.json` for 5 minutes plus a day stale (public/_headers; only one `Cache-Control` rule may match a
path, tests/security.test.ts); everything else is revalidated. A changed file in the fonts, home or scene folders needs a
new file name, because tests/cache-fixed-names.test.ts pins its content.
The build sends the character sprite sheets as lossless WebP bytes under their .png names, with
`Content-Type: image/webp` (scripts/lib/webp-sheets.ts): the same pixels in fewer bytes. The PNGs in public/assets stay
the source, and the dev server sends those.

Character tiles: a built-in character's tile shows its tile picture, a ready-made 3D render (`bun run build:thumbs`
after a sheet or the 3D tile drawing in src/voxthumb.ts changes; tests/thumbs.test.ts fails on a missing picture or a changed idle frame, not on changed drawing code), and never requests its sheet, also without WebGL or with the browser's data saver on. An uploaded
character, or a built-in whose tile picture fails to load, is drawn in the browser instead: from its idle picture (one
frame, `public/assets/idle/<id>.png`) while still, and from its sheet when it moves (hover, focus, picked) or has no
idle picture.

Inside a room, the leaderboard (full and `top`), the crown board, the character list and the sprite list answer from memory until something changes, and after a wake from the `kept_rows` table (`server/room-kept.ts`). `kept_rows` (`WITHOUT ROWID`) holds four keys only: `board`, `sprites`, `custom` and `crown`; a `top` answer never gets a row. A `top` of 10 or less that is not in memory runs a short query and is kept in memory only. A saved answer is the raw SQL rows under its exact query text and bindings: a different tag, a row that fails to parse or an answer over 500,000 characters falls back to the query. Each saved key is written at most once per 60 seconds while the room is awake; a fresh wake may save at once. Saving and reading saved rows are best effort: a failure falls back to the query and never fails the request. Triggers clear a saved answer in the same transaction as each write to its source tables. `kept_rows` is never backed up and a restore deletes it.

Edge cache (server/edge-cache.ts, `caches.default`, `EDGE_TTL`): `GET /api/picker` is kept 30 s, `GET
/api/catalog/:channel` and `GET /api/crown/:channel` 10 s, `GET /api/state/:channel` and `GET /api/looks/:channel` 2 s, and `GET /api/assets/:channel/:id` 60 s, in the colo's cache, keyed by origin, read and channel, plus the id for a picture (no query, and nothing else in the path; looks adds its login list, normalised as the room reads it, so two different lists never share an answer),
so a cold isolate or a burst of overlays doesn't wake every room. Only a 200 without `Set-Cookie` is stored, and a picker answer with a channel room that didn't answer (`degraded`) or a catalog answer whose room read failed is served but not stored; a state, looks, crown or picture answer for the dev token, or for the site owner while they have the channel off (they pass a paused channel's gate), is never stored; on a channel that is on, the owner's answer is the public one and is stored like any other. A cached picture goes out with its own Cache-Control, and a removed picture can still be answered for up to 60 s in a colo that just served it. Any other
cached answer goes out with `Cache-Control: no-store` and `X-PixFray-Edge: hit`, and a cached snapshot's `serverNow`
is set to the current time. `GET /api/catalog/:channel?fresh=1` is answered from the stored copy only when that copy
started being read less than 1 s ago; otherwise it asks the room and stores its answer in place of the copy. Fresh reads
that arrive before the first one is stored each ask the room. The overlay sends it when a fighter wears a sprite id it doesn't
know (a just-approved sprite) and the fighter page after the viewer's sprite changes; a copy up to 1 s old can still
miss a sprite approved in that second, so the overlay asks once more after 1.1 s (src/served/overlay-sync.ts). Nothing
else purges the cache (`caches.default` is per colo). A looks copy can be up to 2 s old, so a hidden duel result may show up to 2 s late, never early; an overlay that asks again right after a looks push can get the older copy, and its once-a-minute re-ask corrects it.
The gates in `handle()` still run first. Admin, auth, profile,
shop and every other route are never cached. Without `caches` (Node, unit tests) every read asks the room.

Only the picker is also served old (`EDGE_STALE`): from 30 s until 120 s after its read began, the copy goes out at once
(`X-PixFray-Edge: hit`) and one refresh per isolate runs behind it under `waitUntil`. Past 120 s, or when the copy carries
no usable read time, the reader waits for a new answer. A copy's age counts from before the rooms were asked. A refresh
that throws or answers something that can't be stored is logged (`edge cache refresh failed`) and leaves the old copy and
its age as they were, so the next reader tries again; one still unfinished after 30 s no longer holds back the next. The
Worker keeps no picker answer in memory, because a refresh would store it again as new; while people keep opening
`/play/`, each room is asked about every 30 s per colo. A channel that was turned off can stay listed for at most 5
minutes: KV shows the change up to 60 s late, `registryRows` and then `publicChannels` each keep what they read for 60 s
per isolate, and the copy answers for 120 s. Only a failed KV write can make it longer, until the hourly compare with
AuthStore. The listed top fighters and their looks are at most 120 s old.

Channel routes `/api/<route>/<channel>[/<id>]` dispatch through one `ROUTES` table in server/worker.ts, whose keys
also build the path pattern (`CHANNEL_ROUTE`). The gates in `handle()` run first (channel state, the WebSocket
upgrade, the write limit); read-only routes are wrapped in `getOnly`, which answers 405 to any other method, HEAD
included. JSON answers, refusals, thrown HTTP errors and body reads come from server/http.ts (§8).

| Method | Path | Auth | Request | Success response | Errors |
|---|---|---|---|---|---|
| GET | `/auth/login[?channel=x][&connect=1\|mods\|bot][&fresh=1][&next=<page>]` | none | none | 302 to Twitch. A nonempty `channel` is canonicalized with `parseChannelKey` before anything else (so `ALPHA%20` is `alpha`; a value that is not a valid channel key is refused with 403, never falling back to the default channel); an absent `channel` uses the default channel. The OAuth `state` is the pending sign-in itself, sealed with `AUTH_SECRET` (AES-GCM, 10 minutes) and echoed in the `__Host-mini_oauth` cookie, so starting a sign-in writes nothing to AuthStore. `next` is the page to come back to, with its query and `#tab` (the pages send their own address); anything that isn't a path on this site, is under `/auth/` or `/api/`, or starts with `//` once `.` and `..` are resolved (`/x/..//evil.example`), becomes `/` (`safeNext` in server/hosts.ts). Without `channel` and with `next=/admin/` (the bare mod page) the sign-in names no channel and comes back to `/admin/?signed_in=1`, where the Worker sends a streamer to their own channel. `connect=1` (nesszerra only) asks for the EventSub chat scopes; `connect=mods` asks the channel's broadcaster for `moderation:read` and comes back to `/admin/?channel=x&mods=connected\|denied\|wrong_account#chat`. `fresh=1` adds `force_verify=true`, so Twitch asks again (the owner page's **Sign in again** before a code save or deploy); sign-up adds it too. The sealed state then carries `verify`, the only way a session gets `verifiedAt` | 403 channel not set up, 403 `connect=1` on a channel other than the default one, 503 when Twitch is not configured |
| GET | `/auth/login?signup=1[&mods=0][&turnstile=<token>]` | none | none | With the optional Turnstile check on (both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` set, server/turnstile.ts), the token from the /start widget is first posted to Cloudflare's siteverify (`secret`, `response`, `remoteip` from `CF-Connecting-IP`); a missing, oversized (over 2,048 characters) or refused token, or a siteverify that can't be reached, goes back to `/start/?error=turnstile_failed` (303) without asking Twitch. With either key unset there is no check. Then 302 to Twitch, asking for `moderation:read` (plus `channel:bot` where `CHAT_BOT=1`) unless `mods=0`, which asks for nothing. Comes back to `/start/?confirm=1`, which asks which channel to set up (`/auth/confirm` below) | 503 |
| GET | `/auth/login?channel=x&connect=bot` | none | none | Only where `CHAT_BOT=1`. 302 to Twitch asking the broadcaster for `moderation:read channel:bot`, so the PixFray bot may read and write their chat; comes back to `/admin/` with `bot=joined` when the server then connected chat as the PixFray bot, else `bot=allowed`, and stores the broadcaster token. The server connects only when the sign-in came from the page's own **Add the PixFray bot** button (a same-origin request, which marks the pending sign-in `asked`), the channel is on and not paused, and chat wasn't disconnected on purpose (a `disconnected` status after a connect stays so until that button is clicked again). If the channel is turned off or removed while that connect waits, the chat is disconnected again (the same action as the admin Disconnect button) and sign-in reports not joined; if that re-check can't read the record, the connection stays and the server logs one `console.warn`. It never takes over another site's chat. Any error or refusal still signs in with `bot=allowed`, and the server logs a `console.warn` with no secrets | as `/auth/login` |
| GET | `/auth/login?bot=1` | none | none | The PixFray bot account's own sign-in (`user:read:chat user:write:chat user:bot`). Stores `bot:twitch` (its id and sealed token) and comes back to `/admin/?channel=<default>&signed_in=1&bot=connected` | 403 `{error:"This site has no PixFray chat bot"}` unless `CHAT_BOT=1` and `BOT_LOGIN` are set; 403 when another account than `BOT_LOGIN` signed in |
| GET | `/auth/callback` | none | Twitch `code` and `state` | 303 to `next` plus `signed_in=1` (older `signed_in`, `mods` and `bot` flags in it are dropped; `/` and `/admin/` get `channel=` when the sign-in named one and the address lacks it), sets the cookie. A signup turns nothing on and signs nobody in: its tokens and identity wait sealed in AuthStore (`confirm:<sha256>`, 10 minutes), the `__Host-pixfray_confirm` cookie names them, and it goes to `/start/?confirm=1`. A signup Twitch refused goes back to `/start/?error=denied\|failed` (and `turnstile_failed` from `/auth/login`). An owner lookup that can't be read is skipped, as a failed one is. The owner lookup is sent together with the identity checks, and its result is used only after they pass | 400, 403, 502 `{error:"Twitch token exchange failed"}` (token answer refused, not JSON or without `access_token`/`refresh_token` strings), 502 `{error:"Twitch identity validation failed"}` (users or validate answer refused or of the wrong shape) |
| GET | `/auth/confirm` | the `__Host-pixfray_confirm` cookie | none | `{user:{id,login,displayName}, known, waiting, termsNeeded, termsVersion}` for the sign-up waiting in this browser (`known`: the account's channel is already on PixFray; `waiting`: it is held for the owner's approval; `termsNeeded`: the account has no saved agreement to the current terms or only an older version, for a new or already-known channel; `termsVersion`: `TERMS_VERSION` from server/terms.ts, the date the pages and server share). A current agreement gives `termsNeeded:false`, and `/start/?confirm=1` then keeps its short question (`Open Stream setup for <name>?`). With none waiting, `{user:null}`; `no-store`, changes nothing; reads at most one `terms:<userId>` record | none |
| POST | `/auth/confirm?user=<id>&terms=<version>` | the same cookie, same-origin | none | `{to}`, the page to open. When the account still needs to agree (new or known, no current agreement), `terms` must equal `TERMS_VERSION`: a missing `terms` is 400 `{error, reason:"terms_required", termsVersion}` and an older or different one is 400 `{error, reason:"terms_outdated", termsVersion}`, with a readable error text, nothing turned on, no agreement saved and the sign-up still waiting (an old page that sends a yes without a version gets this readable error too). With the current version the agreement is saved under `terms:<userId>` with `where:"signup"` before or together with turning the channel on, once per version; an account that already agreed to the current version writes no agreement and may omit `terms`. A failed agreement save leaves the channel off and puts the waiting sign-up back, so a retry works. Turns on the channel of the account that signed in (a repeat signup or a built-in channel changes nothing), stores the broadcaster token when `moderation:read` was granted (unless Channel Points was connected while the question waited: that newer token stays), joins chat as the PixFray bot when `channel:bot` was (never on a paused channel, a chat disconnected on purpose or another site's chat), sets the session cookie and answers `/admin/?channel=<login>&signed_in=1#chat` with `bot=joined`, else `bot=allowed`. A refused signup answers `/start/?error=full\|taken\|review` with no session (`full` also when 100 failing signups already wait for review and this one is new; `taken`: the channel name was set up by a different Twitch account, after a rename, or it is a built-in channel and the account isn't its `builtinChannelIds` id); a past-broadcast list that can't be read counts as `unchecked` in the streamer check. With no sign-up waiting (ran out, or already answered in another tab), `/start/?error=expired`. The waiting sign-up is taken before anything is done, so only one press ever acts; a server error puts it back until its first deadline, so the button works again | 400 `terms_required`/`terms_outdated`, 403, 409 (`user` isn't the account waiting) |
| POST | `/auth/confirm?cancel=1` | the same cookie, same-origin | none | `{forgotten}`: true when it dropped the waiting sign-up, false when there was none or a yes already took it. Neither POST clears the cookie, which may already hold a newer sign-up from another tab; it runs out after 10 minutes | 403 |
| POST | `/auth/logout` | cookie | none | `{ok:true}`, clears the cookie and the session. The page then reloads its own address (minus the sign-in flags), so signing out keeps the page and channel | 403 when cross-origin |
| POST | `/auth/logout-everywhere` | cookie | none | `{ok:true}`, clears the cookie and ends every session of this account on every device (sets `sessgen:<id>`, see above). **Sign out everywhere** on `/admin/` and `/admin/dev/`; the page reloads as after sign-out | 401 `{error:"Sign in with Twitch"}` without a session, 403 when cross-origin, 405 for anything but POST |
| GET | `/api/session` | optional | none | `{user:{id,login,displayName}\|null, owner, configured, channels:["nesszerra","miolafff"] (the built-ins), productionEnabled:false}`. `productionEnabled` is a constant `false` left from the first rollout, when production stayed closed until the broadcaster was onboarded. Nothing reads it; use `channelState` instead. | 503 when secrets are missing |
| GET | `/api/channels` | none | none | `{channels:[login,...], defaultChannel}` (`defaultChannel` is what a URL without `?channel=` falls back to; the overlay uses it): the built-ins first, then the enabled (not paused) registry channels in sign-up order. Cached 60 s per isolate. The picker at `/play/` (intro/index.html) shows "Which stream are you watching?" with one button per channel; every link the site, sign-in and `!fray` hand out carries `?channel=` so a fighter is never saved to the wrong channel by default. Bot lines never put punctuation right after a link (Twitch chat takes it into the link), and the pages drop characters a login can't hold from the end of `?channel=` and show the clean address (`channelParam` in src/channel-param.ts), so `?channel=miolafff,` still opens miolafff | |
| GET | `/api/picker` | none | none | `{channels:[{login, top:[{displayName, username, elo, avatar}], catalog?}], catalog}`: the `/play/` picker in one request. Same channels and order as `/api/channels`; `top` is up to three fighters with at least one ranked duel, `catalog` per channel lists only the uploaded looks they wear (whole entries), and the top-level `catalog` is the built-in list as `{id, url}` entries (the picker reads no other field). Kept in the colo's cache (edge cache, above), not in the isolate. Each channel room is asked for `/leaderboard?top=3` and the Worker keeps three, so a room reads only the rows it needs. | |
| GET | `/robots.txt`, `/sitemap.xml` | none | none | robots: `Disallow: /api/` and `/auth/` on the production host, `Disallow: /` on the staging and test hosts. sitemap: production host only, lists `/`, `/play/`, `/changelog/`, `/privacy/`, `/terms/`, `/stream-avatars-alternative/` (omits `/start/`, the same document as `/`); 404 elsewhere | |
| POST (GET for export) | `/api/devtools/:channel/profile\|chat\|live\|shop\|style\|export` | dev token (test site only) | as the matching site route; see docs/DEVTOOLS.md | the same room call as the matching site route; `chat` (`{userId, username, displayName?, text, mod?}`) plays one fake chat line through the room's `/dev-chat` (read as the PixFray bot reads chat; `mod` is a mod badge) and returns the bot's reply as `{reply, replies?, reason}`, never posted to Twitch (a room with no chat subscription first gets a local `local-dev-…` one; a room on a real Twitch chat subscription, connected or pending, answers 409 `real_chat_connected` and changes nothing; docs/DEVTOOLS.md); `export` returns the raw room tables; `style` (`{userId, amount}`, a whole number up to ±100,000) adds style dollars as a channel point reward would (the room's `/dev-style`, clamped to 0 to 1,000,000), returning `{ok, userId, styleDollars}`, 404 `no_fighter` | 400 `invalid_body` (`text`, `userId`, `username`, `displayName`, `mod`, `live` or `streamId` of the wrong type), 400 `{error:"Invalid profile fields"}` (a profile field of the wrong type), 401 without the token (an owner session gets 404), 403 channel off, 409 `real_chat_connected` (`chat` on a room on real Twitch chat) |
| POST, DELETE | `/api/devtools/:channel/sprite` | dev token (test site only) | POST `{login, label, image:"<base64 PNG>"}`; DELETE `{login}`. `login` is a devtools bot, `testbot_a` to `testbot_d` (`DEV_SPRITE_BOT`, server/sprites.ts) | POST: the viewer send's checks (`validateSprite`), then the room's `/dev-sprite` (`seedDevSprite`) stores it and approves it with `reviewSprite` (`reviewed_by` `devtools`): 201 `{ok, id, status:"live", worn, url}`, a live `viewer_sprites` row owned by `testbot:<letter>` in the catalog, worn when the bot has a saved fighter; no daily send counted, the 300-approved cap applies (409 `live_limit`, and the refused seed leaves no row). DELETE: the room's `DELETE /dev-sprite?userId=` (`removeDevSprites`) removes every sprite the bot owns, as a mod's remove does: `{ok, userId, removed:[id]}` (`[]` when none) | 400 `not_a_bot` (any other login, checked in the Worker and the room), 400 `invalid_label`, 400 `image_dimensions`, 415 `not_png`, 413 `image_too_large` (a POST body over the sprite limit: "The sprite is larger than 64 KB"), 413 `body_too_large` (a DELETE body over 1 KB), 401 without the token (an owner session gets 404), 403 channel off, 405 other methods; the room's `/dev-sprite` is 404 on a Worker without `DEV_TOOLS_TOKEN` |
| GET | `/api/health` | none | none | `{ok:true, version, commit}`: the `package.json` version and the git commit (40 hex, `-dirty` when built with local changes) from the `BUILD_VERSION` / `BUILD_COMMIT` text bindings `cloudflare.config.ts` sets at build time; each reads `unknown` when unset or of the wrong shape (server/build.ts). Safe to show: the version is on `/changelog/` and the commit is a build id, never a secret. `scripts/deploy.ts` reads it. Nothing else, so no configuration shows (the owner's `/api/dev/diagnostics` has `twitchConfigured`, and `worker.version` from the same binding) | 503 `{ok:false, version, commit}` when secrets are missing |
| GET | `/api/access/:channel` | optional | none | `{owner, broadcaster, moderator, canManage, reason}` | 403 for a channel that isn't set up |
| GET | `/api/state/:channel` | none | none | Snapshot (section 3) | 403, 405 |
| GET | `/api/leaderboard/:channel` | none | none | Up to 100 `Profile` rows without `dollars` and `styleDollars` (`?private=1`, canManage only, keeps them; the mod page uses it), ordered by elo desc, then wins desc, then username; the room route takes `?top=N` (1-100, ranked fighters only; other values are ignored) for the first N rows (quick-duel results still on stream are not shown yet; see Game rules); answered from memory until something changes | 403 |
| GET | `/api/crown/:channel` | none | none | This week's crown race: `{week:ms, resetsAt:ms, champion:Row\|null, rows:Row[]}`, `Row = {userId, username, displayName, points, wins, losses}`. `champion` is last week's winner with last week's numbers; `rows` is up to 100, best first, counting only duels the stream has shown (docs/DUELS.md "The weekly crown"). Up to 10 s old (section 2, edge cache) | 403, 405 |
| GET | `/api/looks/:channel?u=login1,login2` | none | at most 20 logins, read from the first 600 characters | `{login:{avatar, color, hat, pet, petTier, morePets, morePetTiers, petSpots, recolor, petColor, accessory, trail, winEffect, taunt, title, displayName, elo}}` for viewers with a saved fighter only. `morePets` lists the other pets the viewer brings (at most 2, in order) and `morePetTiers` their tiers; `pet` stays the lead. `petSpots` lists the spot of each brought pet (at most 3 spot ids, in place order: lead, 2nd, 3rd; each `behind|front|shoulder|head|above|far`); with no chosen spots it is the default for the pack brought (`behind` for 1 pet, `behind,front` for 2, `behind,front,shoulder` for 3). The overlay uses it for chat-only viewers, batched every 2 s; with the socket down, a saved look is cached 5 min and asked for again when its viewer next chats after that, "no saved fighter" is cached 1 min, and a failed lookup (such as a 429) is retried after 10 s, not cached. Every registered profile in a live snapshot replaces that viewer's cached look, so a fighter changed on the website or a new Elo stays on stream after the server drops the viewer from its active list (10 quiet minutes). Changes to viewers off that list arrive as a looks push (section 3). With the arena socket up, a chatter with no saved look, or one marked stale (socket open, reset, or a failed request), is asked by their next chat message; age alone never triggers a chat ask. One shared refresh every 15 min since the last full refresh asks for all unlisted on-stage viewers together (at most 2 batches for 29 players); between those, the minute timer asks only on-stage viewers whose look is missing or stale. A socket open or reset does a full refresh and restarts the 15 min. With the socket down, every unlisted on-stage viewer is asked each minute. Only a new or retried connection counts as the socket being down, not a `degraded` chat or a failed state read (`socketChange`). Kept 2 s in the colo's cache per login list (Edge cache above). | 403 |
| GET | `/api/catalog/:channel` | none | none | `[...static characters.json, ...custom entries]` (section 5), answered from memory until something changes | 403 |
| GET | `/api/profile/:channel` | cookie | none | `Profile & {morePets:[id], petSpots:[spotId], owned:{pets:[id], hats:[id], recolor:[id], petcolor:[id], accessory:[id], trail:[id], effect:[id], taunt:[id], title:[id], slots:n, petSlots:n, rolls:{petId:[stat]}, rerolled:[petId]}, builds:[Loadout\|null]}` or `null`. `slots` is 1 free plus the bought ones, and `petSlots` is 1 free plus the bought ones (at most 3); `rolls` holds the 4 stats each owned legendary pet rolled, and `rerolled` the legendaries whose free reroll is used; `petSpots` is the spot of each brought pet in place order (lead, 2nd, 3rd), at most 3 ids from `behind|front|shoulder|head|above|far`, beside `pet` and `morePets`; with no chosen spots it is the default for the pack brought (`behind`, `behind,front` or `behind,front,shoulder`), and unknown or duplicated ids in stored data fall back to that default. `builds[i]` is slot i's saved loadout (`avatar, color, defaultAbility, stats, hat, pet, morePets, petSpots` and the 7 cosmetic fields), `null` if never saved; the active slot is always the profile itself | 401 |
| GET | `/api/profile/:channel/others` | cookie | none | `{fighters:[{channel, avatar, color, defaultAbility, lastSeen}]}`: the viewer's saved fighters on other channels that are on or paused, newest `lastSeen` first. It checks the channels in AuthStore `fighters:<userId>` plus the built-in ones, at most 5. Only the base look; gear stays on its channel. The fighter page offers these as "Use my <channel> fighter" when the viewer has no fighter on this channel | 401, 404 any other subpath or method |
| POST | `/api/profile/:channel` | cookie | `{avatar, color:"#rrggbb", defaultAbility:"strike"\|"heavy"\|"heal", stats?:{power,guard,luck,crit,dodge,counter,vitality}, hat?, pet?, morePets?, petSpots?, recolor?, petColor?, accessory?, trail?, winEffect?, taunt?, title?, build?}`, max 4000 bytes. `stats` are checked against the points from shown wins (a duel result the stream hasn't played yet doesn't count) plus check-ins, `hat` against the shown wins or a bought hat (server/upgrades.ts; a non-string `hat`, null included, is `invalid_profile`), and `pet` (`""` for none, at most 64 chars) against the pets the fighter owns (`pet_locked`); a change of stats or of the summed pet boost while the fighter is in a duel is refused (`in_duel`); changing only `petSpots` is allowed during a duel, because it changes no boost. Leaving `pet` out keeps the saved lead pet. `morePets` is an optional list of at most 2 pet ids, in order, for the other pets brought; each is checked against the pets owned: more pets than slots is `pet_slot_locked`, a pet not owned is `pet_locked`, a pet that is not in the shop anymore is `unknown_pet`, and the same pet twice is `duplicate_pet`. Without a lead `pet` the first of `morePets` becomes the lead. Leaving `morePets` out keeps the saved ones, so a page open before the release loses nothing. `petSpots` is an optional list of at most 3 spot ids, in place order (lead, 2nd, 3rd), each one of `behind|front|shoulder|head|above|far`, beside `pet` and `morePets` and free for everyone with a pet (also with one pet): an unknown id is refused as `unknown_pet_spot` and the same spot twice as `duplicate_pet_spot`. Leaving `petSpots` out keeps the saved ones, so a page open before the release loses nothing and an older server version breaks nothing. When a pet is taken out or an uploaded pet is deleted the other pets keep their own spots, and when another pet becomes the lead each pet keeps the spot it stood on. Each cosmetic field is `""` (none) or an id from `/api/shop` `items` that the fighter bought (`item_locked`; the one already worn is kept); left out keeps the saved one. `build` (an integer 0 to 4, else a plain 400; a slot not bought yet is `invalid_build`) is the slot the loadout is saved to, and it becomes the active one; left out = the active slot. A save never changes Elo, wins, losses or the last opponent: a fighter off the active list (10 quiet minutes) rejoins with the ones in its saved profile. | `{profile, revision}`; `profile` carries `upgrades`, `owned` and `builds` as in the GET (a build saved with an uploaded pet deleted since comes back without it: the next pet leads, and `pet` is `""` only when none is left) | 400 invalid field or unknown character, 401, 403 "That sprite belongs to another viewer" (a viewer sprite with another `owner`), 413 |
| GET | `/api/sprite/:channel` | cookie | none | The viewer's own sprite: `{live, pending, rejected, submitsLeft, aiLeft, ai:{available, left}, limits}`. `live` has `url`; each is `{id, label, status, createdAt, ...}` or `null`. `ai.available` is false where the Worker has no `AI` binding (local dev, tests). `aiLeft` and `ai.left` are 0 once the viewer's AI redraws failed 3 times that day. | 401, 403 channel off |
| GET | `/api/sprite/:channel/pending` | cookie | none | The viewer's waiting sprite PNG (`private, no-store`) | 401, 404 |
| POST | `/api/sprite/:channel` | cookie | `{label:1-24 chars, image:<base64 PNG, data: prefix allowed>, ai?:bool, walk?:<base64 PNG, data: prefix allowed>}`; at most 128 by 128 px and 64 KB for the still, and the optional walk sheet must be 4*(still.width+64) by still.height, at most 65,536 bytes (a PNG; animated PNGs are refused). The page makes the PNGs (src/spritify.ts). The Worker forwards the session's id and name, never ones from the body | 201 `{ok:true, pending}`. Replaces the viewer's waiting or turned-down sprite | 400 `invalid_label` (also a label that is not text), `invalid_image` (also an image or walk that is not text), `invalid_upload` (`ai` not a boolean), `image_dimensions` ("The walk frames don't match the sprite"), 413 `image_too_large`, 415 `not_png` (also animated still or walk), 401, 409 `queue_full` (40 waiting per channel), 429 `daily_limit` (6 sends per viewer per UTC day) |
| DELETE | `/api/sprite/:channel/pending\|live` | cookie | none | `{ok:true}`. `live` also puts fighters wearing it back on `player` | 401, 404 `not_found` |
| POST | `/api/sprite/:channel/redraw` | cookie | `{image:<base64 PNG or JPEG under 512 px a side, at most 768 KB>}` | `{ok:true, image:<base64>, left}`: Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`, 512 by 512) redraws the subject as pixel art on white. The page then pixelates it like any picture. A failed model call gives the redraw back and counts as a failure; after 3 failures by one viewer in one channel in one UTC day the room refuses that viewer's redraws until the next UTC day, before the account counter, the site counter and the model. A refusal by the account or site limit is not a failure | 400 `invalid_image`/`image_dimensions`, 401, 413, 429 `ai_daily_limit` (3 per viewer per day), `ai_failed_limit` `{error:"AI redraw failed 3 times today. Try again tomorrow, or use the pixel version."}` (the third failure's own answer and every later try that day), `ai_channel_limit` (60 per channel per day), `ai_account_limit` `{error:"You've used your 6 AI redraws for today. The pixel version still works.", retryAfter}` plus `Retry-After` (6 per account per UTC day across every channel, counted in AuthStore after the room's take and before the site counter) or `ai_site_limit` `{error:"AI redraws are used up for today. Try again tomorrow.", retryAfter}` plus `Retry-After` (250 for the whole site per UTC day, counted in AuthStore before the model runs; a failed model call still counts there), 502 `ai_failed`, 503 `ai_unavailable` (no AI binding, or AuthStore can't count the site's redraws: the redraw is refused, not run). The room's take is given back when the account or site refuses; the account's count is not given back when the site refuses, because both restart at 00:00 UTC; a failed model call keeps the account's and the site's counts. A room whose take answer isn't JSON gives 502 `ai_failed` before the model runs, and a refund the Worker's counter refuses or fails to deliver is logged as `sprite AI quota refund refused` or `sprite AI quota refund failed` |
| GET | `/api/sprites/:channel` | canManage | none | `{pending:[Sprite], live:[Sprite]}`; `Sprite = {id, userId, username, displayName, label, status, bytes, width, height, ai, createdAt, reviewedBy, reviewedAt, hasWalk, walkOk}` | 401, 403 |
| GET | `/api/sprites/:channel/:id` | canManage | none | The PNG of a waiting or approved sprite (`private, no-store`); `<id>_walk` is its walk sheet (pending or live, 404 when it has none) | 404 |
| POST | `/api/sprites/:channel/:id` | canManage | `{action:"approve"\|"reject"\|"remove", walk?:bool}` | `{ok:true, ...}`. Approve makes it live (replacing the viewer's previous one), adds it to the catalog and puts the viewer in it; a sprite with a walk needs `walk:true` (keeps and serves the walk) or `walk:false` (drops it); without a boolean `walk` it is refused with `walk_unseen`. Reject drops the image and walk; remove deletes a live one (and its walk) and puts its wearers back on `player`. Each changes the snapshot revision | 400 `invalid_action` (also a non-boolean `walk`), 404 `not_found`, 409 `wrong_status` (already reviewed), `walk_unseen` ("This sprite has walk frames. Reload the mod page and check them before approving.") or `live_limit` (300 approved per channel), 401, 403 |
| GET | `/api/pets/:channel` | none | none | `{pets:[{id, label, tier, boost:{power,guard,luck}, price, custom, url?, width?, height?}], hatPricePerWin, limits:{maxPets, maxBytes, maxSide, maxLabel}}`: the 28 built-in pets (drawn by src/served/pets.ts), then the channel's uploaded pets. Open while the channel is paused | 403 |
| GET | `/api/pets/:channel/:id` | none | an uploaded pet id (`p-<slug>-<6 hex>`) | the PNG | 404 |
| POST | `/api/pets/:channel` | canManage | `{label:1-24 chars, tier, stat, stat2?, image:<base64 PNG, data: prefix allowed>}`; at most 64 by 64 px and 64 KB. `stat` is power, guard or luck (not used for legendary); epic needs a different `stat2` | 201 `{ok:true, item}` | 400 `invalid_label`, `invalid_tier`, `invalid_stat`, `invalid_image`, `image_dimensions`; 409 `pet_limit_reached` (24 per channel); 413 `image_too_large`; 415 `not_png` |
| DELETE | `/api/pets/:channel/:id` | canManage | none | `{ok:true}`. Removes the pet from every owner (no refund) and from every pet slot it holds (on stage, in saved profiles and saved builds, closing the gap) | 404 |
| GET | `/api/shop/:channel` | none | none | `{pets (as /api/pets), hatPricePerWin, items:{recolor, petcolor, accessory, trail, effect, taunt, title:[{id, label, price, loot?, boss?}]}, slots:{max:5, prices:[2nd, 3rd, 4th, 5th]}, petSlots:{max:3, prices:[2nd, 3rd]}}` with this channel's prices. Pet slot prices are duel dollars only. Taunts and titles are fixed preset lines; nothing a viewer types reaches the stream. A loot-only item (`loot:true`, price null: a recolor, accessory, trail, win effect, taunt or title) is never sold; only a `!loot` roll gives it. A boss-only item (`boss:true`, price null: the `slayer` "Boss Slayer" title) is never sold and never rolled by loot; only the top hitter on a beaten boss gets it. Pet colors have no loot-only items. Open while the channel is paused | 403 |
| POST | `/api/shop/:channel` | cookie | `{kind:"pet"\|"reroll"\|"hat"\|"slot"\|"petslot"\|"recolor"\|"petcolor"\|"accessory"\|"trail"\|"effect"\|"taunt"\|"title", id, price?}` (`petslot` needs no id: it buys the next pet slot (the 2nd, then the 3rd, each once and kept for good; paid from duel dollars only, never style dollars); `slot` needs no id: it buys the next build slot; `reroll` takes an owned legendary pet's id and rolls its 4 stats again for free, once, always to a different set; `price` is the integer price the page showed, checked against the current one) | `{ok:true, reason:"bought", kind, id, price, dollars, styleDollars, owned}`. A pet and a pet slot are paid from dollars only; anything else spends style dollars first, then dollars. The dollars spent are the shown balance (hidden duel payouts don't count yet). Logged as a command, with `fromStyle` | 400 `unknown_item`, `already_unlocked` (the hat's wins are reached), `hats_not_for_sale` (`hatPricePerWin` 0), `loot_only` (a loot-only item), `boss_only` (a boss-only item); 401; 403 while paused; 404 `no_fighter`; 409 `owned`, `not_enough` (`{price, dollars, styleDollars}`), `max_slots` (5 slots already), `max_pet_slots` (all 3 pet slots already), `price_changed` (`{price}`: a mod changed it since the page loaded), `rerolled` (that pet's reroll is used), `in_duel` (a reroll while the fighter is in a challenge or duel); a reroll of a pet not owned or not legendary is 400 `unknown_item` |
| GET | `/api/admin/:channel` | canManage | none | Snapshot plus `{chatStatus (section 4), history:[{version,config,actorId,actorName,at,note}] (newest first, 50 max; actorName is the Twitch display name at save time, empty for older rows), customUsage:{count,limit,bytes}, botStatus (section 4, bot replies), access:{owner,moderator,canManage,reason}, overlays (open protected role=overlay sockets, at most 8), modsReady (broadcaster token stored), modsLapsed (see 2a), overlayKey (the channel's 32-byte hex overlay key, created on first view and kept about 20 years in AuthStore as `overlaykey:<channelKey>`; returned only to the channel's broadcaster or the site owner, omitted for a moderator), firstOverlayAt (ms when the room's first overlay socket connected; 0 for never; the setup checklist), chatBot (`{login, debug}` where the PixFray bot is configured, else `null`; `login` is empty until the bot account has signed in), lootOn and bossOn (true where the channel runs loot drops or chat bosses, `LOOT_CHANNELS` / `BOSS_CHANNELS`), channelState ("builtin"\|"on"\|"paused"), termsNeeded (true only for the channel's own broadcaster when their saved agreement is missing or older than `termsVersion`; false for a moderator or the site owner on someone else's channel, which read no agreement), termsVersion (`TERMS_VERSION`)}` | 401 signed out, 403 not a mod |
| POST | `/api/admin/:channel` | canManage | `{action, payload?}`, max 12000 bytes. Any `actorId` you send is replaced by the session user. | `{ok:true, reason, revision, ...}` | 400 / 403 / 404 / 409 with `{ok:false, reason, error}`; 400 `invalid_body` when `action` is not exactly an action name (1 to 32 ASCII letters, as written in the table below: a padded name such as `"restoreRank "` is refused, never trimmed), `payload` is not an object, or a field the action reads has the wrong type (`takeover`, `value`, `names`, `note`) |
| WS | `/api/live/:channel[?role=overlay]` | none | Upgrade | Read-only overlay socket (section 3). OBS overlays send `role=overlay` so the admin setup checklist can count them; the copied link also carries `key=<overlayKey>`, and the Worker passes `trusted=1` to the room only when that key matches the channel's `overlaykey:<channelKey>` record (constant-time; untrusted or missing keys connect as ordinary sockets, so old links keep working). The first 8 trusted `role=overlay` sockets in a room are protected, and any more connect as ordinary viewer sockets. At 200 open sockets in a room (a socket already closing does not count), a joiner that is not a protected overlay is refused (503 "room full") unless it can displace a socket (1013 "room full"): a joiner with `role=overlay` first replaces the oldest ordinary socket of its own network that did not ask for `role=overlay`. Otherwise, with N = the joiner's network's unprotected sockets + 1: when N is over 4 and no other network has more than N unprotected sockets, the joiner is refused; in every other case the oldest unprotected socket of the network holding the most unprotected sockets goes (networks with 4 or fewer count alike; sockets that did not ask for `role=overlay` first on a tie). Closing a socket of a network with more than 4 lowers the sum of squared network sizes, so rejoining tabs stop pushing each other out of such networks; in a full room of only small networks (4 or fewer) each join still replaces someone. Protected overlay sockets are never dropped. A joiner taking a protected slot always gets in: it closes the oldest ordinary tab of its own network, then its own network's unprotected overlay sockets, and only when neither exists, the usual pick from the busiest network, so it closes another network's tab only when its own network has none to give. The client waits 30 to 60 s before reconnecting after a 1013 close, doubling the base for each repeat up to 150 s (total 150 to 300 s), and the streak resets after a socket stays open 60 s (`src/served/room-full.ts`); ordinary drops still reconnect at once, and a refused join (503) retries with the ordinary growing backoff. The first protected (trusted, keyed) overlay socket a room ever gets, when the stage has no players and no open duels and the channel has no saved fighter, is sent one `{"type":"welcome"}` message (an untrusted `role=overlay` socket is an ordinary socket: it gets no welcome and does not mark the setup step) (the overlay plays a fight between two sample fighters, `src/served/overlay-welcome.ts`; nothing is stored or sent to other sockets). `overlay.html?preview=1` connects with no `role` (`role=""`), so a preview is not counted as an overlay and gets no welcome. The Control room tab's preview iframe is such a preview and runs muted: `mutedPreview` in `src/served/overlay-stage.ts` (`mute=1`, or `preview=1` inside a frame) makes `playSound` in `src/served/overlay-fx.ts` return before any audio is made, so the mod page never plays duel sounds. | 403 when `Origin` is another site, 426 without an upgrade, 503 `{error:"room full"}` when a full room refuses the joiner (above), 429 over the per-network limit (16 sockets per IPv4 address, or per IPv6 /64, from `CF-Connecting-IP`; an IPv4-mapped IPv6 address counts as its IPv4) |
| POST | `/api/eventsub` and `/api/eventsub/<32 hex>` (the private address, section 4) | Twitch EventSub HMAC signature (section 4) | Twitch webhook body, max 64 KB | verification: 200 `text/plain` challenge; notification, revocation, unknown types and duplicates: 204 | 404 any other path under `/api/eventsub/`, 400 missing headers or bad JSON, 400 `invalid_body` (signed body whose `subscription`, its `condition` or `event` is not an object), 403 bad signature or stale timestamp, 405, 413, 503 secrets missing or room failure (Twitch retries) |
| POST | `/api/ingest/:channel` | local bridge HMAC: `X-PixFray-Timestamp` (Unix seconds, ±5 min) and `X-PixFray-Signature: sha256=<hex>` over `<timestamp>.<raw body>`; no session, cookie or Origin check | `{platform?:"youtube"\|"tiktok"\|"rumble"\|"bridge", messageId, timestamp?, user:{id, login, displayName?, color?, isMod?, isBroadcaster?}, text}`, max 4096 bytes. Required: `messageId`, `user.id`, `user.login`, `text` (1-512 chars). User ids without a `:` get the platform prefix (`yt:`, `tt:`, `rumble:`, `bridge:`). Only lines starting with `!` reach the room; replies come back in the JSON synchronously and nothing is posted to Twitch or another platform | 200 `{ok:true, accepted:true, reason, reply, replies}` or `{ok:true, accepted:false, reason:"not_command"}`; 400 invalid JSON/payload; 401 missing secret (`ingest_not_configured`), bad/missing/stale timestamp or bad signature; 403 channel off or platform disabled; 404 invalid channel key; 405; 409 `duplicate` (same `messageId` within 10 min in this isolate); 413 body over 4096 bytes; 502 room failure |
| GET | `/api/assets/:channel/:id` | none | none | `image/png` atlas bytes. For viewer sprites, `<id>_walk` is the walk sheet, served only when the row is live and approved with `walk:true` (viewer sprite pictures and walks are cached 60 s in the browser and at the edge, so a mod's removal stops showing within a minute) | 404 |
| GET | `/api/assets/:channel` | canManage | none | `{items:[CatalogEntry & {bytes,createdBy,createdAt}], usage, limits}` | 401, 403 |
| POST | `/api/assets/:channel` | canManage | `{label:1-32 chars, mode:"single"\|"frames", fps:1-30, atlas:<base64 PNG, data: prefix allowed>, frames:[Frame], animations:{idle?,walk?,attack?,ko?,jump?,cheer?:[Frame]}}` | 201 `{ok:true, item:CatalogEntry, usage:{count,limit,bytes}}` | `{ok:false, reason, error}`: 400 `invalid_label`/`invalid_*`/`too_many_frames`/`frame_too_large`/`frame_out_of_bounds`/`atlas_dimensions`, 413 `atlas_too_large`, 415 `not_png`, 409 `custom_limit_reached`, 401, 403 |
| DELETE | `/api/assets/:channel/:id` | canManage | none | `{ok:true, id, usage}` | 404 `not_found`, 401, 403 |
| GET, POST | `/api/sentry/:channel` | owner (the site owner's session; the test site's dev token too; a mod gets 403 `owner_only`) | POST `{action:"forget", login}` (login lowercased, `a-z0-9_`, 1-25 chars); GET has no body; POST `{action:"settings", enabled?, level?}` (boolean, integer 1-5, no other keys) changes the channel's sentry settings as the owner, and answers `{ok:true, enabled, level}` | GET `{count, settings:{enabled, level}, chatters:[{login, firstSeenAt, lastSeenAt, streamsSeen, messages}], pings:[{login, rules:string[], at, streamId}], customLevels:boolean}`, `customLevels` true while the secret's `levels` are in use, chatters newest first by `lastSeenAt`, 200 at most; `count` is every row; `pings` is the newest 100 Discord pings, newest first. POST `{ok:true, deleted:n}`: that login's rows and its `sentry_pings` rows are deleted, `n` is how many chatter rows (0 for an unknown login) | 401 `sign_in_required` (no session), 403 `owner_only`, 404 for a channel not in `SENTRY_CONFIG` `channels` (no room is made), 400 `invalid_body`, 405 |
| GET | `/api/feedback/:channel` | owner (the site owner's session only; a mod gets 403 `owner_only`, a signed-out caller and the dev token get 401) | none | `{count, items:[{id, at, userId, login, text, messageId}]}`, newest first | 401 `sign_in_required` (no session), 403 `owner_only`, 404 for an unregistered channel (no room is made; every registered channel is served, paused too, not only the sentry list), 405 |
| GET | `/api/dev/diagnostics` | owner | none | `{worker:{version,twitchConfigured,productionEnabled,deployedVersion}, eventsub:{privatePath,oldPath,chat:{total,items},rewards:{total,items}}, room:{channel,revision,chat:{connected,lastSeen,status},chatStatus,paused,configVersion,players,openDuels,sockets:{live},errors,errorsBySource,lastError}, integrations:{github:{configured,missing[],repo,base,workflow}, cloudflare:{configured,missing[],versionMetadata}}, usage}`; `errors` and `lastError` count only `room` and `worker` entries, because command lines and warnings (also listed in `errorsBySource`) are not errors; `eventsub` (section 4) | 401, 403 |
| GET, POST | `/api/dev/restore` | owner | POST `{channel, at:ms}` or `{channel, undo:true}` | Point-in-time restore of one channel's room (Cloudflare keeps 30 days of every SQLite Durable Object). `at` must be between 30 days and 1 minute ago. The Worker calls the room's internal `POST /dev/restore` (arms the restore point, returns the undo point and the revision), `POST /dev/restart` (`ctx.abort()`, so the next session loads it) and `POST /dev/restored` (revision = max(old, restored) + 1, broadcast, looks reset), then keeps `{at, restoredAt, by, undo}` in AuthStore `restore:<login>` for 30 days. `undo:true` restores to that undo point and drops the record. Only one restore of a channel runs at a time: while one holds `restore-lock:<login>` in AuthStore, a second POST gets 409 `restore_running`; the lock expires two minutes after it is taken, so a restore that dies frees the channel by itself. A restore that ran past those two minutes leaves the record alone, and answers `undoSaved:false`, when another restore of the channel holds the lock or finished meanwhile. Answers `{ok, channel, at, undone, undoSaved, players, profiles}`. GET `?channel=` answers `{channel, last:{at, restoredAt, by}\|null, windowDays:30}`. Only that room goes back; the channel registry, sessions and other channels don't. POST (`at` and `undo`) needs the owner's Twitch sign-in from the last 10 minutes made with `fresh=1`; an older session gets 403 `fresh_login_required`. The test site's dev token may restore `site.config.js` `restoreTestChannel` only. GET needs no fresh sign-in. | 403 `fresh_login_required` (POST, an older session), 400 `invalid_restore_time`/`channel_required`, 400 `invalid_body` (`channel` not text, `undo` not a boolean), 404 `unknown_channel`, 409 `nothing_to_undo`, 409 `restore_running`, 501 `restore_unavailable` (local dev), 502 `room_unavailable`/`restart_pending` |
| GET, POST | `/api/dev/backups?channel=<login>[&day=YYYY-MM-DD[&user=<login or id>]]` | owner | POST `{channel?}` | Daily backups (`server/backups.ts`). A cron trigger at 09:00 UTC starts that day's `BackupWorkflow` instance (id `backup-<YYYY-MM-DD>`, so a second start that day does nothing; server/backup-workflow.ts) when the `BACKUP_FLOW` binding is there: one step lists the channels, then one step per channel (retried 3 times, 30 s apart and doubling), then a report step when any failed, then a prune step. A list or prune step that fails for good is logged as a Worker error, then the instance errors. Without the binding (local), when the Workflow can't be reached, or when today's instance already exists as errored or terminated, the cron itself goes channel by channel. Either way each channel's room is called (built-in and signed up, paused too) at its internal `POST /dev/backup {at, status}`; the room gzips its `/dev/export` JSON, with the export head, into the `BACKUPS` D1 database: `backups(channel, day, at, bytes, data BLOB)`, one row per channel per UTC day, a second run that day replaces it. Rows older than 90 days are dropped after each run. A room that fails is logged as a Worker error and the rest still run. GET `?channel=` answers `{channel, keepDays:90, backups:[{day, at, bytes}]}` newest first; `&day=` downloads that day's export as `mini-chat-<login>-<day>-backup.json` (same shape as `/api/dev/export`); `&user=` answers `{channel, day, exportedAt, profile, purchases[], builds[]}` for one fighter. POST backs up one channel (or all) now: `{day, channels:[{channel, ok, bytes\|reason}]}`. | 503 `upstream_error` (`&day=` or `&user=` on a stored backup that is not gzip of an export with `exportedAt` text and `profiles`/`purchases`/`builds` rows with a `userId`), 400 `channel_required`/`invalid_day`, 400 `invalid_body` (POST `channel` not text), 404 `no_backup`/`fighter_not_in_backup`/`unknown_channel`, 501 `backups_unavailable` (no D1 bound, local dev), 401, 403 |
| GET | `/api/dev/ranks?channel=<login>&user=<login or id>[&limit=1..500]` | owner | none | The fighter's rank history, newest first (default 100 rows): `[{at, userId, username, elo, wins, losses}]`. A login means the account holding it now (a user id means that account), so a login that moved to a new account shows only the new account's rows. The room keeps a `rank_log` row each time a stored profile's elo, wins or losses changes (SQLite triggers on `profiles`, `server/ranklog.ts`), so duels, resets, restores and saves all land there. Rows are kept 365 days; a room's first rows are its fighters' ranks when the table was created. | 400 `invalid_user`, 401, 403 |
| GET, DELETE | `/api/dev/logs[?channel=<login>&source=room\|worker\|command\|warn\|alarm\|duel\|chat&limit=1..100]` | owner | none | GET: log rows `[{id,at,source,message,context}]`, newest first. Each source keeps its own tail: 200 rows for `alarm`, `duel` and `chat`, 500 for the rest, and the busy three stop storing after 300 rows a UTC day (50 when the `ANALYTICS` binding is there; still counted). Holds error rows (`room`, `worker`), `command` rows (chat commands, purchases, gifts, profile saves, and every `!loot`: `<login> loot -> <outcome>`, a prize or why it paid nothing: `closed`, `closed_again`, `already_rolled`, `new_account`, `no_fighter`, `nothing`, `owned_item`), `warn` rows (refused profile saves with the reason, bot replies held back, alarm bursts, a day past 25,000 or 50,000 requests and alarms), `alarm` rows (each alarm set, cleared and run, with the reasons due; an alarm that ran only a loot timer which did nothing, such as an offline channel's, stores neither its run nor the next set), `duel` rows (challenge, duel, rank and pair events) and `chat` rows (EventSub non-notification messages, chat connect events, bot replies sent). Every trace is also one JSON console line `{log, message, ...context}` in Workers Logs (3 days), including lines never stored here: each chat line heard (first word and length only), held bot replies, other room events (`log` `event`) and sign-up steps (`log` `signup`, LIVE_FIX.md "Follow a sign-up"); `node scripts/logs.ts` reads them. DELETE clears the rows. `?channel=` is canonicalized with `parseChannelKey` (`MiolaFFF` reads `miolafff`; padded or percent-encoded keys resolve to the same channel key); a malformed nonempty value or a name that is not set up is refused before the handler runs, with 404 `unknown_channel` and no room touched. The routes that read `?channel=` themselves (`backups`, `export`, `restore`) keep their own rules. | 404 `unknown_channel`, 401, 403 |
| GET | `/api/dev/stats?channel=<login>[&days=1..14]` | owner | none | `{channel, days:[{day:"YYYY-MM-DD", counts:{name:n}}]}`, newest UTC day first, 14 days kept. Counters include `requests`, `ws_messages`, `alarms`, `alarms_idle`, `rows_written` (SQLite rows the tracker wrote), `analytics_points` (Analytics Engine data points the room sent), `bot_sent`, `bot_failed`, `bot_held[_<reason>]`, `fray_reply` (a `!fray` help reply the bot sent, not the timed reminder or `!fray on/off/debug`), `new_chatter_fighter` (a first-time fighter saved by a chatter whose sentry row is on their first stream, `streams_seen` 1), `eventsub_<kind>`, `event_<type>` and `log_<source>`. The room adds in memory and saves after every alarm (only every 10 s during an alarm burst of 20 or more alarms under a second apart), on each read, after a request once 10 s have passed since the last save, and at least every 30 s while busy, so a room that hibernates loses at most the last 10 s of request counts. | 401, 403 |
| GET, POST | `/api/dev/settings` | owner | POST `{action:"config"\|"rollbackConfig", payload}` or `{action:"connectChat"\|"disconnectChat", takeover?:true}` | The same versioned config as `/api/admin` (history rows carry the owner's actorName); chat actions answer like the admin ones | 400 (`invalid_body` when `takeover` is not a boolean), 403 `reconnect`, 409, 502 |
| GET, POST | `/api/dev/channels` | owner | POST `{action:"pause"\|"resume", login}` | `{builtin:[login], max, channels:[{login,enabledAt,pausedAt,pausedBy,review?,terms:{version,at}\|null}], progressBatch:40, currentVersion:TERMS_VERSION, termsKnown, builtinTerms:{[login]:{version,at}\|null}}`. `terms` is each signed-up channel's saved agreement summary (or null), and `builtinTerms` the same per built-in channel from the one `list("terms:")` read, so the owner page's Terms column needs no extra request. `termsKnown` is false when that listing failed (then the summaries are null and the page shows Unknown, never Not yet). GET no longer returns setup progress; the owner page reads it from `/api/dev/progress` in batches of `progressBatch` after the list renders | 400 `builtin`/`unknown_action`, 400 `invalid_body` (`login` not text), 404 `not_found`, 403 `full` (resuming past 200 channels on), 503 `upstream_error` (AuthStore unreachable or its list not an array; a single registry record of the wrong shape is left out of every list and logged as `registry records skipped <keys>`) |
| GET | `/api/dev/progress?logins=a,b,c` | owner | `logins`: comma-separated, lowercased and de-duplicated, at most 40 (one room read each, within the Free plan's 50 subrequests per request). Each must be a built-in or a turned-on channel (a paused one is `unknown_channel`). POST gets 405. | `{progress:{login:{overlays,source,lastChatAt,players,firstOverlayAt,firstDuelAt}}}`. `source` is `""` while chat isn't connected. `firstOverlayAt` and `firstDuelAt` are when the room's first overlay connected and its first duel finished (ms; 0 for not yet, or before the room started keeping them). A login whose room read fails is left out. Read only. | 400 `logins_required`, 400 `too_many_logins` `{max:40}`, 400 `unknown_channel` `{invalid:[...]}`, 401, 403 |
| GET | `/api/dev/signups` | owner | none | `{days:30, from, start, signin}`: sign-up page opens and new Twitch sign-ins over the last 30 UTC days, today included; `from` is the first count in them (ms, 0 with none). `start` counts a browser opening bare `/start/` as a page (`Sec-Fetch-Dest: document`, not a prefetch, not `?error=`, `?confirm=` or `?switch=`), counted on its 302 redirect to `/`, not on `/` opens (`opensStart` counts only the bare `/start/` redirect); `signin` counts an account with no channel yet, once, when its channel is saved. Each stops at 5,000 a day. The owner page adds the channel, overlay and duel steps from `/api/dev/channels` and `/api/dev/progress` | 401, 403 |
| GET | `/api/dev/export?channel=<login>` or `?registry=1` | owner | none | `?channel=` is canonicalized with `parseChannelKey`; a blank value answers 400 `export_target_required` and a nonblank value that does not parse answers 404 `unknown_channel`. A JSON download (`Content-Disposition: attachment`). `channel`: `mini-chat-<login>-<YYYY-MM-DD>.json` = `{format:"mini-chat-export", version:1, exportedAt, kind:"channel", channel, status:"builtin"\|"on"\|"paused", counts:{profiles,configVersions,customCharacters,purchases,builds,customPets}, profiles[], purchases[], builds[], customPets[], config, configVersion, configHistory[], customCharacters[]}`. Profiles carry elo, wins, losses, looks, upgrade stats, hat, `lastOpponentId`, check-in points (`bonus`, `checkins`, `streak`), `dollars`, `styleDollars`, the pet, the 7 worn cosmetics and the active `build`. `purchases` = `[{userId, kind, itemId, price, boughtAt}]` (bought pets, hats, cosmetics and build slots), `builds` = `[{userId, slot, data}]` (each slot's saved loadout). `customCharacters` and `customPets` hold metadata only, no images. `registry`: `mini-chat-channels-<date>.json` = `{format, version, exportedAt, kind:"registry", builtin, channels:[{id,login,enabledAt,pausedAt,pausedBy}]}`. Neither includes Twitch tokens. A paused channel still exports. The Worker reads one room through its internal, read-only `GET /dev/export` (`server/developer.ts`). | 400 `export_target_required`, 404 `unknown_channel`, 502 `room_unavailable`, 401, 403 |
| GET | `/api/dev/usage`, `/api/dev/versions` | owner | none | Request usage and Worker versions from the Cloudflare API, or `{configured:false, error}` / `missing[]` when `CF_API_TOKEN`/`CF_ACCOUNT_ID` are unset. An answer of the wrong shape is that call's API error: usage `{configured:true, error:"Analytics query failed", status}`, versions `{script, deployments:[], versions:[], error:"Cloudflare API error <status>"}` | 401, 403 |
| GET/POST | `/api/dev/code/tree`, `code/file`, `code/save`, `code/pr`, `runs`, `deploy`, `promote`, `hotfix`, `rollback` | owner (`code/save` and `deploy` also refuse the dev token, 403 `owner_session_required`; `code/save`, `deploy`, `promote`, `hotfix` and `rollback` need the owner's Twitch sign-in from the last 10 minutes made with `fresh=1` (a plain sign-in does not count), else 403 `fresh_login_required` `{error:"Sign in again to do this (within the last 10 minutes)."}`. Other `/api/dev` routes take any owner session, except `restore` POST, which needs the fresh sign-in too (see the restore row)) | See docs/LIVE_FIX.md | GitHub-backed flow | 502 `github_error` `{githubStatus}` for a GitHub error, and for an ok answer of the wrong shape with the message `<step>: GitHub <status> unreadable answer` (an already-merged pull request whose answer has no `merge_commit_sha` answers 409 `merge_commit_missing` before any dispatch; when the deploy fails after the merge, its error answer also carries `merged:{number,sha,alreadyMerged}`, so the merge is not reported as lost; a merge answer without `sha` stops `promote` before production is dispatched, and its message `Merge pull request (it may have merged; check GitHub): …` says to check GitHub before retrying; a hotfix whose pull request answer is unreadable is still deployed and answers 202 with `pr:null` and `prError`); 409 `merge_commit_missing` (`promote` on an already-merged pull request with no merge commit sha), 400 `invalid_body` (`code/pr` `title` or `body` not text); 400 `invalid_pull_request` (`promote` on a pull request whose head and base repositories are not both present with the same numeric id, so a fork, a deleted fork or a missing base repository; compared by id, not name, so a renamed repository still passes; refused before any merge or dispatch, merged or not); 501 `{reason:"github_not_configured", missing:[...]}` until `GITHUB_TOKEN`/`GITHUB_REPO` are set; 404 `unknown_route`, 405 `method_not_allowed`. The dev token gets 403 `owner_session_required` on `promote`, `hotfix` and `rollback` with `target:"production"`. `code/save` refuses build files for everyone with 403 `build_file` (`package.json`, `package-lock.json`, `bun.lock`, `bunfig.toml`, `.npmrc`, `site.config.js`, `site.config.ts`, `cloudflare.config.ts`, `vite.config.{js,mjs,cjs,ts,mts,cts}`, `postcss.config.{js,mjs,cjs,ts,mts,cts}`, `.postcssrc`, `.postcssrc.{json,yaml,yml,js,cjs,mjs,ts,cts,mts}`, `wrangler.{json,jsonc,toml}`, `tsconfig.json` and `tsconfig.<name>.json`, `types/`, `scripts/`; readable, not saved) |

Sentry record (server/sentry.ts, step 1 of sentry mode). The channels are `channels` in the `SENTRY_CONFIG` Worker secret, JSON like `{"channels":["somechannel"],"levels":{"3":{"emotes":12}}}` (unset or broken: nothing is recorded). It is a secret so the list and the site's own limits stay out of the public repo. Each room keeps `sentry_chatters (user_id PK, login, first_seen_at, last_seen_at, streams_seen, last_stream_id, messages)`. A chat line on a listed channel, while it is live (`currentStream`), upserts one row: `messages` +1, and `streams_seen` +1 when the stream id differs from `last_stream_id`. The Worker posts only the message id, user id and login to the room's `POST /sentry/chat`, sent inside `ctx.waitUntil`; a failure is logged and never changes a reply. Plain and command lines both count; Shared Chat lines from another channel do not. A redelivered line counts once, deduplicated by message id in memory (the last 1000 per room), so a restart can count a redelivery again. No message text is stored. The table is not in `/api/state`, `/api/dev/export`, the daily backups or the room `GET /export` (named tables only), and `streams` is never written by this step. Forget deletes the login's row; the next counted line creates it again.

Sentry rules and pings (step 2). The Worker derives seven features from Twitch's raw chat event (`sentryFeatures`, server/sentry-rules.ts, called in server/eventsub.ts on the raw `event`, before `slimEvent`) and sends them in the `/sentry/chat` body as `features` `{link, letters, upper, emotes, mentions, hash, badge}`. `parseSentryChat` checks each field (booleans; `letters` and `upper` integers 0-500 with `upper` <= `letters`; counts 0-500; `hash` 8 lowercase hex digits; `badge` `mod`/`vip`/`sub`/empty) and drops the whole object when one is off; a missing object records the line with no rule. For sentry pings and records, message text never leaves the Worker and is never stored; only the `!feedback` embed (below) sends message text to Discord. A counted line (live, not a redelivery) runs `sentryRules`, which `checkRules` in server/sentry.ts calls. Mods and VIPs trip nothing. `new_account` (account under 7 days) and `early_link` (a link in the chatter's first 3 lines, once warm or from an account under 30 days) apply to everyone else. The behaviour rules (`repeat_spam` 3 same lines in 60 s, `caps_wall` 20+ letters at 80%+ caps, `emote_wall` 10+ emotes, `mass_mention` 4+ mentions) apply only to a chatter who is not a sub, has under 20 counted lines, and, while the record is cold, has an account under 90 days. The numbers above are the level 3 defaults. The defaults for levels 1-5 are the `SENTRY_LEVELS` table in server/sentry-rules.ts, and `levels` in `SENTRY_CONFIG` replaces any of its numbers for the site (`sentryLevels`); one unknown key, wrong type, 0 limit on a running rule, `repeats` over 10 or `capsPercent` over 100 drops all of `levels` and the defaults apply. A trip with no `sentry_pings` row for (user_id, stream_id) writes that row, then under the room's 5-per-minute limiter (`pingLimiter`, server/discord.ts) `sendSentryPing` posts to `env.SENTRY_DISCORD_WEBHOOK`; an unset secret means no post. A held-back ping keeps its row, and the next ping that goes out carries a `Held back` field (`N more pings in the last minute`). Room tables: `sentry_streams (stream_id PK, first_seen_at)` (`warm` is 3 or more streams, the current one included); `sentry_pings (user_id, stream_id, rules, at, PK (user_id, stream_id))`, kept 30 days; `sentry_chatters.account_created_at` (ms, 0 = unknown), added by a guarded ALTER, caches the Helix account age, looked up only for a link or a new chatter, at most 20 lookups a minute per room. The repeat window (same hash, 60 s) lives in memory only.

Sentry settings and command (step 3). Each room keeps one `sentry_settings` row (`id` 1: `enabled`, `level`, `updated_at`, `updated_by`); with no row the channel is on at level 3. `level` is 1-5 and picks the `SENTRY_LEVELS` row that `sentryRules` uses. While it is off, `recordSentryChat` counts nothing: no message id is claimed, no lookup or rule runs, and no row is written. The table is named-only like the other sentry tables. The Worker's `POST /sentry/settings` takes `{enabled?, level?, by}` (strict: any other key, a level outside 1-5 or a non-boolean `enabled` answers `invalid_body`; an empty patch writes nothing and answers the current settings) and answers `{ok:true, enabled, level}`. For a chat command the query names the chat message (`?message=<message_id>&at=<Twitch timestamp, ms>`): the room claims `sentry:<message_id>` in `eventsub_seen` (server/dedupe.ts, 11 minutes) before it writes, and a repeat writes nothing, answers `duplicate: true` with the current settings and gets no Discord answer. The id is in the query because a room on an older version ignores a query and refuses an extra body key. The chat command `!sentry` (server/eventsub.ts, inside the sentry block, on lines that aren't Shared Chat and aren't PixFray's own bot) acts only for the broadcaster or the owner (`sentryOwnerId`): `!sentry on|off`, `!sentry level N` or `!sentry N` (1-5) change the setting, a bare `!sentry` asks for the status, and anything else gets the usage line. It works while sentry is off. The handler (`sentryCommand`) gets the channel, the chatter's login, the message id and timestamp, and the parsed value only, never the text. The Worker answers each command on the owner's Discord webhook (`sendSentryNotice`: no mentions, not limited by the ping limiter), never in chat, as one embed (`sentryStatusEmbed`: title `Sentry on|off in <channel>`, the level and what it checks, footer `Set by|Asked by <login>`; a line it can't read gets `sentryUsageEmbed`).

`!feedback` (server/feedback.ts). Any viewer, live or offline, in any channel where the bot is on, needs no saved fighter. `!suggest` is a hidden alias. An existing custom command named `!suggest` or `!feedback` keeps working in its channel (custom wins); mods cannot save a new custom command named `!feedback`. The whole text after the command word is kept: invisible and control characters are stripped, whitespace is collapsed and trimmed, and the result is capped at 400 characters; empty text gets one usage line and saves nothing. Rows go to the room tables `feedback` (`id`, `at`, `user_id`, `login`, `text`, `message_id`; the newest 200 are kept) and `feedback_uses` (message id, user id, time, kept 2 days), which drives dedupe by message id (a redelivered message id never saves or pings twice) and the limits of 1 per 60 s and 5 per UTC day per user id in a channel (computed from the table, so they hold even when the 200-row cap prunes rows). A message is saved even when the bot's chat reply cap is full. The reply thanks the user by @login and never repeats the text. Then one embed goes to `env.FEEDBACK_DISCORD_WEBHOOK` (or `env.SENTRY_DISCORD_WEBHOOK` while that is unset) with `<login> in <channel>` as the author line (linked to the viewer's Twitch page), the text as a heading (plain when over 120 characters), small links to the channel and the GET `/api/feedback/:channel` route, and the time, with `allowed_mentions.parse` empty and markdown, links and mentions escaped in the text; it is sent with `waitUntil`, under a limiter separate from sentry pings of at most 5 a minute per channel (the footer of the next embed that goes out says how many were held back); fake chat from the dev tools goes through the same path and its embed is gray and its author line starts with `TEST · `. A missing webhook or a failed post keeps the row and never changes the chat reply. The text is never logged. The tables are not in the export.

Edge rate limit (Cloudflare WAF). Zone `pixfray.xyz` (pixfray.xyz and staging.pixfray.xyz): ruleset "PixFray rate limit" (id `0bbc82dec3f244d38ea0b11639cd555c`), rule id `b85a8eee254845a682b50a4f609ad1a6` (version 6, 2027-01-01), the limits below. It covers `/auth/` and `/api/`, the old webhook address `/api/eventsub` included, and leaves out only production's private webhook address (section 4). It also covers the pages the Worker answers: `/`, `/index.html`, `/robots.txt`, `/sitemap.xml` and paths starting with `/admin`, `/start`, `/play`, `/changelog`, `/privacy`, `/terms` or `/intro`. Static files under `/assets/` and the overlay are not counted. The rule also covers `/assets/clips/` and `/stream-avatars-alternative`, which are Worker-answered: clips need the Worker for byte ranges (`server/clips.ts`), and the comparison page stays in `runWorkerFirst` because the Worker gives it the test site's `X-Robots-Tag: noindex`, the channel-domain 302 and the no-slash 301 (both added in ruleset version 7 / rule version 6 on 2027-01-01). Zone `miolaf.xyz` (chat.miolaf.xyz and test.chat.miolaf.xyz, whose Workers were deleted on 2026-10-08): ruleset "PixFray rate limit" (id `c14d229ed8534be9b8d10168bcfc664d`), rule id `c7ecb06b07954bf6b2207c726dab6a1f` (ruleset version 2, 2026-10-03). Expression `starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/auth/")`, 20 requests per 10 s per IP and colo, then block for 10 s, so one IP can make at most about 86,000 Worker requests a day (the free quota is 100,000). The Free plan allows only this one rule, 10 s windows and 10 s blocks. It lives in Cloudflare, not in this repo. To undo it, put the ruleset for phase `http_ratelimit` with an empty rules list. Its block page (429, sometimes 403) is HTML or plain text, or, for a request with `Accept: application/json` (as `api()` sends), JSON with `cloudflare_error: true`: the pages' fetch helpers (`api()` in src/api.ts, re-exported by src/ui.ts, and the upload tool in src/served/upload.ts) turn any 403 or 429 that isn't JSON or has that mark into a 429 with `{ error: "Too many requests in a few seconds. Wait <n> seconds and try again", reason: "edge_rate_limited", retryAfter }` (`edgeLimited` in src/served/parse.ts; `<n>` is `Retry-After`, 1-60, else 10), so a page never reads it as lost access. `api()` retries a blocked GET up to twice, each time after the full `Retry-After` plus 0.5 s; writes are never retried. Every Worker 403 and 429 is JSON without `cloudflare_error`.

### 2a. Channel registry (server/channels.ts)

Built-in channels come from `CHANNELS` in `server/auth.ts`. Signed-up channels live in the AuthStore
Durable Object. Signup is open: a Twitch sign-in through `/auth/login?signup=1` turns on the
channel of that account only, so nobody can turn on someone else's channel.

- Broadcaster (`isBroadcaster`): the signed-in login equals the channel's slug, the platform matches and the platform
  user id matches. For a built-in Twitch channel the id is `BUILTIN_IDS` (`site.config.js` `builtinChannelIds`; a
  built-in with no id there has no broadcaster). For a signed-up channel it is `channel:<key>.id`. Every sign-up writes
  the id, so a channel with no record, or a record without an id, has no broadcaster.

- `channel:<key>` = `{id, login, platform?, enabledAt, pausedAt?, pausedBy?, review?:{reasons, at}}`, where `platform`
  is omitted for Twitch and `key` is the bare login for Twitch or `<platform>:<slug>` otherwise. `login` is the slug. At most 200 channels can be
  on, counted over every live `channel:` row (the list has no cut-off); a new signup past that goes to `/start/?error=full`, and resuming a channel counts against
  the cap too. About 500 (`MAX_WAITING`) failing signups at most wait for review at once, each for 30 days (`REVIEW_MS`), after which an unapproved one is dropped and its streamer can sign up again: a new failing signup past that is refused `full` and saves nothing, while an account already waiting still gets `review`. The limit is approximate: signups that finish at the same moment are counted before any of them is saved, so each can pass it. `pausedBy` is `owner` or `broadcaster`. A channel the owner turned off stays off until
  the owner turns it back on: the streamer's `resumeChannel` gets 403 `owner_off`. The owner's change always saves; a
  streamer's change or sign-up saves only over the record it was checked against, and is checked again when that changed (409
  `changed` after three tries).
- Signup review: a new channel turns on at once only when the account is at least 30 days old and is
  Affiliate or Partner or has a saved past broadcast. Otherwise it is saved turned off (`pausedBy:owner`)
  with `review.reasons` from `young`, `never_streamed` and `unchecked` (the past-broadcast lookup failed),
  and the signup lands on `/start/?error=review` (again on a repeat signup). The owner's `resume` on
  `/api/dev/channels` approves it: the note is dropped and the channel turns on.
- AuthStore `list("channel:")` or `list("terms:")` (RPC; the HTTP form is `GET /list?key=channel:` or `key=terms:`) returns `[{key, value}]` (500 max). Any other prefix is refused (400 over HTTP). `listRecords` leaves out a row whose value is not of the shape above and logs its key (`registry records skipped`), so one bad record never hides the other channels; `listTermsMap` likewise leaves out a bad `terms:` row and returns null when the listing fails.
- `terms:<userId>` = `{userId, login, version, at, where}`: a streamer's agreement to one terms version (`login` lowercased, `version` an ISO date, `at` ms, `where` `signup` or `admin`). Kept about 20 years (`TERMS_MS` in server/terms.ts; AuthStore accepts expiries up to 21 years for these keys). Saved once per version with compare-and-set: a save only writes over the value it read, and a newer saved version is never overwritten by an older one; it survives turning the channel off and on and removing the channel from PixFray. Read only at sign-up (`GET`/`POST /auth/confirm`), by the channel's own broadcaster's admin page (at most one extra read when the broadcaster opens it) and by the owner overview's `list("terms:")`; viewers, the overlay and the bot never read it.
- `overlaykey:<channelKey>` = a 32-byte hex string: the channel's overlay key, created lazily by the admin view (`GET /api/admin/:channel`) for the broadcaster or site owner, kept about 20 years and returned only there as `overlayKey` (and by `rotateOverlayKey`). A `role=overlay` socket's `key` is compared with it in constant time; the Worker keeps a short per-isolate copy (5 minutes when present, 30 s when absent) so anonymous live attempts don't read AuthStore every time, and a 64-hex shape check rejects other values before any read. The key is never forwarded to the room or kept in a cache key.
- `ingest:<channelKey>` = `{sealed, createdAt, rotatedAt?}`: a channel's local bridge secret, sealed with `AUTH_SECRET` (AES-GCM) and kept about 20 years. Only `issueIngestSecret` / `rotateIngestSecret` (same operation) write it, replacing the old secret so it stops working at once; `readIngestSecret` opens it for HMAC checks. The secret is returned only by the admin action `ingestSecret`; no GET or admin view exposes it. The per-isolate dedupe window for repeated bridge `messageId`s is 10 minutes and is not durable.
  Old `invite:` records from before 2026-10-06 are no longer read and expire on their own.
- `channelState(env, ch)` is cached per isolate (60 s for a hit, 10 s for a miss), so pausing reaches
  every isolate within about a minute. It reads `channel:<login>` from AuthStore, never from KV.
- Registry copy in Workers KV (`REGISTRY` binding, optional; key `channels`, the whole `listRecords` list as JSON).
  `registryRows` answers this isolate's copy (a minute), then KV, then AuthStore on a KV miss, an unreadable value or a
  KV error; a miss or a stale value is written back (never on a KV error). Each registry change (`saveChannel`: sign-up,
  pause, resume, review approval) replaces this isolate's copies at once and rewrites the KV key once. KV has no
  compare-and-set, so every KV write lists AuthStore again afterwards and writes the newer list when it changed meanwhile
  (at most twice more, `REGISTRY_RECHECKS`): an isolate whose list predates another isolate's change can't leave the
  older list in KV. A failed KV write or recheck, or a list that still changed after the last recheck, makes the next read compare KV with
  AuthStore again. Each isolate
  also compares KV with AuthStore at most hourly and rewrites it only when they differ. KV may show a change up to 60 s
  later in other locations, so only readers that can lag use it: `publicChannels` (`/api/channels`, the `/play/`
  picker) and `isFull` (the picker's `full` flag). Sign-up's and resume's "full" checks, EventSub routing by Twitch id
  (`findChannel`), backups, the owner pages and `channelState` (a paused channel's bot must stop) list or read AuthStore.
  Without `REGISTRY` (local dev, tests) every reader uses AuthStore. `/api/session` lists the built-ins only. Where the PixFray bot
  is configured (`CHAT_BOT=1`), EventSub serves every channel that is on (the webhook finds the room by
  Twitch id in the registry); without the bot, only the default channel can connect to chat.
- `fighters:<userId>` = `{channels:[login]}`, the channels where the viewer saved a fighter, newest save first, at most 8. A successful `POST /api/profile/:channel` moves the channel to the front; kept 90 days from the last save. Read by `GET /api/profile/:channel/others`.
- `modsconnected:<login>` = `{at}`. Written when mod access is connected (`connect=mods`, a signup that grants `moderation:read`, or `connect=1`), and also by an admin page view that finds a stored token without one. Expires after 20 years (the AuthStore accepts expiries up to 21 years for `channel:`, `modsconnected:`, `bot:`, `terms:` and `ingest:` keys, 100 days for everything else). An isolate that has seen it keeps it for 5 minutes, so the mod page's refresh reads only the token each time; a missing one is never kept.
- `broadcaster:<login>` = the sealed Twitch token plus `touched` (ms). It is kept 90 days from its last use: every save refreshes the expiry, the hourly token validation re-saves it, and an admin page view re-saves it when `touched` is more than 7 days old. A 401 from Twitch renews the access token with the stored refresh token, and the new pair is saved before it is used. If the record expires or the refresh fails, mod checks stop (`modsReady:false`).
- `GET /api/admin/:channel` adds `points` (`{rewards:[{rewardId, title, cost, dollars, subscriptionId, status, createdAt}], redemptions:[{id, at, rewardId, user, outcome, dollars, marked}] (the latest 20), limits}`) `pointsLogin` (the points sign-in link) and `pointsReady` (true when the stored broadcaster token holds `channel:manage:redemptions`; the mod page shows **Allow channel point rewards** to the broadcaster or owner until it is). A reward's `status` is the subscription status Twitch answered when it was made (usually `webhook_callback_verification_pending`) until a revocation replaces it, so a pending status is not a fault.
- `GET /api/admin/:channel` adds `modsReady` (the `broadcaster:<login>` record exists) and `modsLapsed` (`modsconnected:<login>` exists but `broadcaster:<login>` is gone). They are never both true. `modsLapsed` makes the admin page show "Expired" and "Reconnect mod access" instead of "Connect mod access" in Stream setup.
- `OWNER_TWITCH_ID` is a text binding, nesszerra's public Twitch id `445610108`, declared for prod and test in `cloudflare.config.ts`. When it is set, `isOwner` compares the session user's id to it and ignores the `owner:nesszerra` record (which expires 90 days after the last sign-in). If Twitch's lookup of the owner login returns another id, sign-ins still work for everyone, the `owner:` record is not written, and the holder of the old login gets no owner power; flows that need the owner (`pending.connect`) refuse with 403 `owner_config`, and one line is logged. It is not declared when `cf dev` runs with `MINI_LOCAL_TEST=1` (the test server), where seeded sessions use owner id 900001 and the `owner:nesszerra` record decides. A plain `cf dev` without that flag does declare it.
- An overlay on a paused or unknown channel draws nothing and reloads every 5 minutes. One that was
  already open when the channel was paused keeps running until OBS reloads it.

### Admin actions (`POST /api/admin/:channel`)

| action | payload | Effect |
|---|---|---|
| `config` | `{patch:{...}, baseVersion?, note?}` (`config` works as an alias of `patch`) | Validates the patch (section 7), increments `configVersion` and records a history row. A `baseVersion` that does not match returns 409 `config_version_conflict`. Running duels keep their old rules. Any mod may change game, overlay and bot settings, but the economy/rank/loot/price keys (`initialElo`, `eloK`, `pairRankedPerStream`, `checkinPoints`, `streakBonus`, `winDollars`, `lossDollars`, `giveEnabled`, `giveMinDuels`, `lootEveryMin`, `lootWindowSec`, `lootNothingPct`, `lootStreamerLuck`, `lootOwnedCommon`, `lootOwnedRare`, `bossWinDollars`, `bossLossDollars`, every `*Price*` key and `hatPricePerWin`) are the broadcaster's or site owner's only: a mod's patch touching one returns 403 `broadcaster_only` and changes nothing (`server/config-roles.ts`). |
| `rollbackConfig` | `{version}` | Applies the stored config as a new version, with note `rollback to vN`. A missing version returns 404 `config_version_not_found`. The broadcaster or site owner only (403 `broadcaster_only` for a mod). |
| `cancelDuel` | `{duelId}` | Cancels the duel without scoring it. If it was active, both players go back to maxHp. |
| `resetHealth` | none | Every active player goes to maxHp, and respawn is cleared. |
| `resetRank` | `{userId}` | Sets elo to initialElo and wins and losses to 0, and clears the saved loss run (`loss_streak`, comeback sync). Works for offline profiles too. |
| `restoreRank` | `{userId, elo, wins, losses}` or `{userId, before}` | Sets one fighter's elo (0 to 10,000), wins and losses (0 to 1,000,000), active or offline, to repair a rank lost to a bug, and clears the saved loss run (`loss_streak`). With `before` (epoch ms) it uses the fighter's last rank history row before that time (404 `no_rank_history` when there is none). Site owner only (403 `{error, reason:"owner_only"}`). 400 `invalid_rank`, 400 `profile_not_found`. Logged as a command (`<owner> restored rank <elo>/<wins>/<losses> -> <userId>`). |
| `resetAllRanks` | none | The same reset for every stored profile, and the per-stream pair counts (`pairPlays`) start over. Broadcaster or owner only (403 `{error, reason:"broadcaster_only"}`); clear arena and the other resets stay with mods. At most 5 a UTC day per channel (key `ranks:<channel>`, counted like the daily totals in §1; an allowed press counts even if the reset then fails); over it 429 `{error, reason:"daily_limit", retryAfter}`. |
| `resetRound` | none | Cancels open duels and sets `round` to 0. |
| `resetAll` | none | Clears players, duels and locks. Stored profiles stay. |
| `removePlayer` | `{userId}` | Removes the player from the arena and deletes the stored profile. Broadcaster or owner only (403 `{error, reason:"broadcaster_only"}`). |
| `connectChat` | none | Handled by the Worker, not the room. Ensures exactly one Twitch EventSub `channel.chat.message` webhook for this site (section 4) and records it in the room. Where `CHAT_BOT=1` it subscribes as the PixFray bot (condition `{broadcaster_user_id, user_id:<bot id>}`); otherwise only the default channel can connect, with the owner's own subscription (400 on other channels). `takeover:true` needs the broadcaster or the owner (403 `broadcaster_only`). Returns `{ok, reason, revision, chatStatus}`. 403 `{error, reconnect:"/auth/login?connect=1"}` when Twitch reports missing authorization; 409 `{reconnect}` when the broadcaster id is unknown; 409 `{error, connectedElsewhere}` when another site holds the chat subscription (retry with `takeover:true` to move it here, section 4); in bot mode 409 `{reconnect:"/auth/login?bot=1"}` until the bot account has signed in and 403 `{reconnect:"/auth/login?channel=x&connect=bot"}` when Twitch refuses the bot; 502 when Twitch fails. |
| `disconnectChat` | none | Deletes the subscription at Twitch, marks chat disconnected, pauses duels and cancels open ones (`chat_disconnected`). |
| `pauseChannel` / `resumeChannel` | none | Handled by the Worker; the broadcaster or the owner only (403 for mods). Turns a signed-up channel off or back on (`channel:<login>.pausedAt`). The broadcaster can't turn back on a channel the owner turned off (403 `owner_off`). Fighters, ranks and settings are kept. An off of a channel that is already off saves nothing, except that a site owner's off over a broadcaster's off saves once (changing `pausedBy` to `owner`); an on of one that is on answers `{ok:true}` and saves nothing. Past the admin total (§1) an off still works and an on works 5 times a day, then 429 `daily_limit`. Other isolates notice within a minute. 400 for a built-in channel. Returns `{ok:true, channelState}`. |
| `agreeTerms` | `{version}` | The channel's own broadcaster only (403 `{error, reason:"broadcaster_only"}` for a mod or the site owner on someone else's channel; the site owner on the site's own default channel is its broadcaster). Saves the current agreement under `terms:<userId>` with `where:"admin"`, once per version; a missing `version` is 400 `terms_required` and a different or older one is 400 `terms_outdated`, both with `{error, reason, termsVersion}` and no write. Returns `{ok:true, termsNeeded:false, version, at}`; a second press for the same or an older version writes nothing and answers 200 with the kept record. Counted like other admin writes; the dev token is refused (403 `dev_token_not_allowed`). |
| `resetPair` | `{a, b}` (Twitch logins, `@` allowed) | Clears the two fighters' ranked count for this stream (`pairPlays`), so they get the full `pairRankedPerStream` again. Also `!resetpair @a @b` in chat (broadcaster or a mod). 404 `profile_not_found` (`missing` names the login), 400 `invalid_pair` (the same fighter twice). Logged as a command (`<mod> reset pair <a> <b>`). Returns `{ok:true, reason:"pair_reset", a, b, left}`; `left` is `null` when the channel has no limit. |
| `crownOut` | `{username, out:boolean}` (`@` allowed) | Takes a saved fighter out of the weekly crown race (`true`) or puts them back (`false`), any mod. Out: they leave the board, `!daily` and the new-week line, their fights score for neither side, and a champion's crown goes to last week's runner-up. Their points stay saved and come back with them; opponents keep theirs. It outlasts `removePlayer`. 404 `profile_not_found`, 400 `invalid_out`. Logged as a command (`<mod> took <login> out of the crown race`). Returns `{ok:true, reason:"crown_out"\|"crown_in", displayName, crownOut}`; `crownOut` (`[{userId, username, displayName}]`, everyone who is out) is also in `GET /api/admin/:channel`. |
| `giftDollars` | `{username, amount}` | Adds PixFray dollars to a saved fighter (`@` allowed before the name), or takes them back with a negative amount; the balance stays between 0 and 1,000,000. `amount` is a whole number from -10000 to 10000, not 0 (400 `invalid_amount`); 404 `profile_not_found`. Logged as a command (`<mod> gift <amount> -> <login>`). Returns `{ok:true, reason:"dollars_gifted", username, displayName, amount, dollars}`. A mod (not the broadcaster or the owner) can't gift themselves (403 `self_gift`) and adds at most $2,000 a UTC day on a channel in total (429 `{error, reason:"gift_daily_limit", left}`, counted in the room's `mod_gifts` table at the dollars the receiver's wallet takes, so a gift past the 1,000,000 cap counts only what fits); taking dollars back isn't counted. The Worker sends the room the sender's role (`actorRole`: `owner`, `broadcaster` or `mod`) after the body's own fields; the room treats a missing or unknown role as `mod`. |
| `saveCommand` / `deleteCommand` / `setCounter` | `{name, reply, oldName?}` / `{name}` / `{name, value}` | The PixFray bot's own text commands (room tables `bot_commands`, `bot_counters`; server/botcommands.ts), any mod. A name is `!` plus 1 to 24 of `a-z0-9_`, stored lowercase (400 `invalid_command_name`); it can't be a PixFray command's name (the bot's words, their defaults, legacy words `!checkin`, `!changelog`, `!top`, `!give`, `!pay`, and `!feedback`: 400 `command_name_taken`; retired words `!pet`, `!stats`, `!look`, `!elo` stay free) or another existing command (400 `command_exists`; `oldName` renames). The reply is 1 to 400 characters after collapsing spaces (`empty_command_reply`, `command_reply_too_long`); once filled in, a line over 480 characters is cut at a word break with `…`, and saving a reply whose worst case would be cut still succeeds with `{warning:"reply_may_be_cut", longest, max:480}`; at most 50 commands (`too_many_commands`). In a reply `${user}` is the sender, `${touser}` the first word after the command without `@` (else the sender), `${count x}` adds 1 to counter `x` and shows it, `${getcount x}` shows it; `$(...)` works the same. Saving creates its counters at 0. `setCounter` takes a whole number from 0 to 1,000,000,000 (`invalid_counter_name`, `invalid_counter_value`); deleting a command keeps its counter. In chat, only the PixFray bot answers them: each command at most every 5 s, and every 15 s per chatter, inside the bot's 14 command replies per 30 s (section 4). A reply the cap drops doesn't start the cooldown or change counters. `GET /api/admin/:channel` returns `botCommands` (`{commands:[{name, reply}], counters:[{name, value}], max}`). Returns `{ok:true, reason, botCommands}`. |
| `createPointReward` | `{title, cost, dollars}` | Handled by the Worker; the broadcaster or the owner only (403 `broadcaster_only`). Makes a Twitch channel point reward that adds `dollars` style dollars (server/points.ts, section 4). The title is 1 to 45 characters (400 `invalid_title`), the cost 1 to 1,000,000 points (`invalid_cost`), dollars 1 to 10,000 (`invalid_dollars`); at most 5 rewards per channel (409 `points_max_rewards`). Needs the broadcaster's points sign-in, `/auth/login?channel=<login>&connect=points`, which asks for the earlier scopes plus `channel:manage:redemptions` (409 `{reason:"points_not_connected", reconnect}` until then). 403 `points_not_affiliate` ("Twitch only gives channel points to Affiliates and Partners, and <login> is neither yet."), 400 `points_rejected` when Twitch refuses the title or cost, 502 when Twitch fails or refuses the redemption subscription (the new reward is then deleted at Twitch). The room's reward list is read first: if the room refuses it, that answer is returned and nothing is made at Twitch. A reward the room then refuses is deleted at Twitch too (a failed delete is logged as `point reward undo failed`). Returns `{ok:true, rewards, redemptions, limits}`. |
| `deletePointReward` | `{rewardId}` | Handled by the Worker; the broadcaster or the owner only. Deletes the reward and its subscription at Twitch (a reward already gone at Twitch counts as deleted), then forgets it. 404 `reward_not_found`. Returns the same shape as `createPointReward`. |
| `ingestSecret` | none | Handled by the Worker; the broadcaster or the owner only (403 `broadcaster_only` for a mod). Issues (or rotates, replacing the old one) the channel's local bridge secret and saves it sealed in `ingest:<channelKey>`. The secret is returned only here, once per call, with the webhook URL built from `PUBLIC_ORIGIN` (or the request origin). Returns `{ok:true, secret, webhookUrl}`. Not yet in the mod page UI. |
| `rotateOverlayKey` | none | Handled by the Worker; the broadcaster or the owner only (403 `broadcaster_only` for a mod). Replaces the channel's `overlaykey:<channelKey>` record with a new 32-byte hex key, so old copied OBS links stop being trusted (at once in the rotating isolate, and in other isolates as their live cache expires within five minutes) and only the new key gets a protected overlay slot. The admin view reads the stored key directly, so a broadcaster copying a link always gets the current key. Returns `{ok:true, overlayKey}`. |
| `checkinTest` | `{value:boolean}` (top level) | Handled by the Worker, any mod, on the site channel (`site.defaultChannel`) only; any other channel gets 403. `true` turns check-in test mode on for 15 minutes (room table `checkin_test`, `{until, by}`), `false` ends it. While it's on and Twitch says the channel is offline, `!daily` (also `!checkin` with its rename hint) works out the check-in the next stream would give and answers "[Test, not saved] @name would check in: ..." without writing anything (no points, streak, check-in count or stream row), so it can be repeated. While the channel is live, check-ins count as usual. `GET /api/admin/:channel` returns `checkinTest` (`{until, by}` or `null`) and `checkinTestAllowed` (whether this channel shows the control). Returns `{ok:true, checkinTest}`. |

## 3. Overlay socket `/api/live/:channel`

The server sends a snapshot as soon as the socket opens and after visible changes. Changes are coalesced: the first
one starts a 100 ms wait (`LIVE_FLUSH_MS` in `server/channel.ts`), later ones inside it only replace the state, and
the room then sends the latest state once. So a burst of chat commands reaches each socket as one snapshot. A snapshot
equal to the last one sent (`serverNow` aside) is not sent again. A socket that opens gets its snapshot at once,
without the wait. A looks or loot push sends any waiting snapshot first, so a push never arrives ahead of the state
before it. The only
message a client may send is the text `ping`, which the room's WebSocket auto-response answers with
`pong` without waking the Durable Object; any other client message closes the socket with 1008.
A client that ignores the close and sends 20 more messages is cut off: the room refuses new writes (503, so Twitch
redelivers), finishes the ones in progress (3 s at most), resets (every socket reconnects) and refuses that network's sockets for 10 minutes (429,
`server/stray-sockets.ts`). An upgrade whose `Origin` is another site gets 403.
`src/served/arena-client.ts` pings every 20 s and replaces a socket that has received nothing, not even
`pong`, for 45 s (half open). After 35 s of silence it sends one more `ping` and waits 10 s for the answer, because a
hidden page (an OBS source whose scene is off) can run its timers as rarely as once a minute and may not have pinged. Reconnect with backoff, and read `GET /api/state/:channel` once on load (the overlay's channel-off check and
first snapshot are the same read) and again after each reconnect. A fresh load needs no second read, since a socket that
opens gets its snapshot at once; the client asks again only when the first read failed.

```
Snapshot = {
  type:"snapshot", channel, revision:int, paused:bool,   // paused = chat not connected or config.enabled false
  chat:{connected:bool, lastSeen:ms, status, bot:bool, local:bool}, config:Config, configVersion:int, round:int,
                                                          // local: the test site's fake chat subscription (local-dev-…), never Twitch
  players:Player[], duels:Duel[], events:Event[],         // events: the last 50, oldest first
  serverNow:ms,                                           // server clock when sent
  loot:Loot,                                              // the loot drop as overlays show it (below)
  boss:BossShow,                                          // the chat boss as overlays show it (below)
  crown:{championId}                                      // who won last week's crown race, "" for nobody
}
Player = {userId, username, displayName, avatar, color, defaultAbility, hp, elo, wins, losses,
          lastSeen, registered:bool, respawnAt:ms,         // respawnAt > now means KO'd
          stats, hat, bonus, pet, petTier, morePets, morePetTiers, petSpots, petBoost, recolor, petColor, accessory, trail, winEffect, taunt, title, bot?:true}
Duel   = {id, a, b, status:"pending"|"active"|"completed"|"cancelled"|"expired"|"declined",
          createdAt, expiresAt, startedAt, lastActionAt, hp:{[userId]:int}, rules:{maxHp,
          sharedCooldownMs, abilities}, cooldowns:{[userId]:{sharedUntil, strikeUntil, heavyUntil, healUntil}},
          round, winnerId, ratings:{[userId]:{before,after,delta}}, cancelReason, endedAt}
Event  = {id:string(revision), type, at:ms, ...fields}
```

Deduplicate events by `id`. All `ms` times are server clock. `src/served/arena-client.ts` shifts `event.at`,
`event.respawnAt`, `player.respawnAt` and `chat.lastSeen` by `serverNow − Date.now()` before the overlay
sees them, so a streaming PC whose clock is off still plays fresh events (the overlay drops events
older than 10 s).

Clients parse every frame before using it (`src/served/parse.ts` on the overlay, `parseAdminSnapshot` in `src/parse.ts`
on the mod page). A frame that isn't JSON or has a top-level field of the wrong type is dropped whole and the page
keeps its last good state; a player, duel or event with a field of the wrong type is dropped from its list. Each kind
of drop logs one `console.warn` per page load. Fields a client doesn't read pass through unchecked. A dropped snapshot
makes the overlay fetch its own page again (at most every 30 s), so a server that sends a shape an old overlay
can't read still reloads that overlay to the new code.

Between snapshots the server may also send a looks push (`lookChanged` / `flushLooks` on `ChannelRoom` in `server/channel.ts`):

```
Looks = {type:"looks", looks:{[login]: Look|null}, reset?:true}
Look  = the /api/looks fields, with hidden duel results masked the same way
```

It goes out once per turn of the event loop after any write to a saved fighter (website save, duel result, approved or
removed sprite, rank reset, deleted profile) for viewers who are **not** in `players`; snapshots already carry those.
`null` means the saved fighter was deleted, and the overlay puts that viewer back to their chat name and color.
`reset:true` (all ranks reset, or a deleted custom pet that someone wore) means every cached look is stale. A looks push has no revision and no events. On top of
it, the overlay asks `/api/looks` again once a minute for each on-stage viewer the server doesn't list whose look is missing or stale (every 15 min for all of them with the socket up), so a missed push
fixes itself.

In the loot channels the server also sends a loot push (`lootShow` in `server/room-bot.ts`) when a drop's window opens,
after each `!loot` that rolls (paying or empty), and when the window closes:

```
Loot = {openedAt:ms, closesAt:ms, grabs:[{userId, login, prize}]}   // the push is {type:"loot", ...Loot}
```

`openedAt` and `closesAt` are both 0 while no window is open, or while the channel's `lootOverlay` is off. `prize` is
the chat's wording (`$7`, `the Ocean recolor`), or `nothing` for an empty roll; a `!loot` that doesn't roll (no fighter, a
new account, a second try) sends no push. `arena-client.ts` shifts both times by the clock offset like the event times. The overlay
(`src/served/overlay-loot.ts`) parachutes a chest onto the floor while the window is open, sends a coin from it to each
grabber's fighter with the prize over them (a moth and "Nothing!" for an empty roll), and at `closesAt` floats the chest
off with how many grabbed a prize ("Nothing inside!" when every roll was empty). An overlay
that loads mid-drop shows the chest already down and doesn't replay earlier grabs. Its sounds play only with `sound=1`.

In the boss channels the server also sends a boss push (`bossShow` in `server/room-boss.ts`) when a fight opens, after
each `!hit` that joins, after each 4 second combat round, and when it ends:

```
BossShow = {openedAt:ms, closesAt:ms, bossId, name, hp, maxHp}   // the snapshot field and the push both carry it
BossPush = {type:"boss", ...BossShow, hit?:{n, userId, name, damage}, round?:{n, hits:[hit], struck:[userId], downMs}, result?:{won, hitters, top:{userId, name, damage}|null, pay, paid:[userId]}}
```

`openedAt` and `closesAt` are both 0 while no fight is open. The snapshot never holds a hit, a round or a result, so a
reload shows the present health and time without replaying old hits. `hit` is a viewer joining; `round` is every
standing fighter's attack in that round, then who the boss knocked out and for how long. The last push has the result
(`paid` lists only viewers who got dollars, at most 100; every eligible hitter is paid, also past 100, and only this list stops there). `name` in a hit is the chatter's display name, else the
login; `result.top` is the most damage, even if the title went to someone else. `arena-client.ts` shifts both times by
the clock offset like the event times. The overlay (`src/served/overlay-boss.ts`, `overlay-boss-entrance.ts`)
plays its own entrance on the right side of the arena, draws its name, health bar, `!hit` and time above it,
runs each fighter up to the boss to swing (one with no place there throws a tomato), plays the boss's strikes and
knockouts (`overlay-boss-strike.ts`), and plays the win or time-out ending. An overlay that loads mid-fight shows the boss already standing with the present
health and time. A new boss that opens while the last ending still plays replaces it at once and plays its whole entrance. A silent close (offline, bot off, rank reset, PixFray off) sends the closed push with no result.

Event types and their fields:

| type | fields |
|---|---|
| `challenge_created` | duelId, a, b, expiresAt; `queued: true` is set when a queued fight's turn opened it |
| `challenge_declined` | duelId, declinedBy |
| `challenge_expired` | duelId, a, b |
| `queue_expired` | a, b (a queued fight ran out of its 2 minutes in line) |
| `duel_started` | duelId, a, b, round, hp, maxHp (`{userId: full hp}`, base `maxHp` plus vitality) |
| `duel_action` | duelId, userId, targetId (the actor for heal), ability, amount, hp. Also sent for the final blow. A quick-duel roll adds die (1-6) and one of miss, crit or counter (userId is then the defender who counters), and finisher on the last blow; upgrades add lucky (luck turned a miss into a hit), luckyCrit (crit turned a hit into a crit) and dodged (the defender's dodge turned a hit or crit into a miss, which a counter may follow). An HP-fight strike or heavy that crits adds crit. |
| `duel_completed` | duelId, winnerId, loserId, round, respawnAt, hp, ratings. Quick duels may add flawless (ratings of the winner then include bonus) and decision (`hp` or `sudden_death`); an unrated duel adds `unrated` (`offline`, `new_account`, `pair_cap` or `bot`). |
| `duel_cancelled` | duelId, a, b, reason (`inactivity`, `chat_disconnected`, `duels_disabled`, `moderator_cancelled`, `moderator_reset`, `player_removed`), wasActive |
| `player_respawned` | userId |
| `player_seen`, `profile_saved` | userId |
| `command_seen` | userId, command |
| `config_updated` | actorId, configVersion, config |
| `health_reset`, `all_ranks_reset`, `game_reset`, `round_reset` | actorId |
| `rank_reset`, `player_removed` | actorId, userId |
| `chat_connected` | none |
| `chat_disconnected` | reason (`disconnected` for Disconnect chat, or the Twitch status such as `authorization_revoked`, `user_removed`, `subscription_missing`) |
| `command_rejected` | userId, command, reason, retryAt? (a chat command that did not apply; Twitch gets no reply) |

## 4. Chat source: Twitch EventSub webhook `POST /api/eventsub`

Chat reaches the game only through one Twitch EventSub subscription per channel, delivered by webhook to the
Worker. There is no local process, no socket to Twitch and no heartbeat: everything runs on
Cloudflare. Each chat message costs 1 Worker request and 1 Durable Object request.

Subscription (created by `connectChat` with an app access token from `client_credentials`, cached
sealed in AuthStore as `app-token:twitch`, and per isolate in memory until a minute before it expires, so a bot reply
doesn't read AuthStore for the token; a Helix 401 drops the memory copy and fetches a new token once):
```
{type:"channel.chat.message", version:"1",
 condition:{broadcaster_user_id:<nesszerra id>, user_id:<nesszerra id>},
 transport:{method:"webhook", callback:"${PUBLIC_ORIGIN}/api/eventsub/<32 hex>", secret:<derived>}}
```
- The broadcaster id is `OWNER_TWITCH_ID` or the `owner:nesszerra` record written at sign-in.

Callback addresses: the old `/api/eventsub`, and a private `/api/eventsub/<32 hex>` (`eventsubPath(env)` in `server/eventsub.ts`:
the first 32 hex digits of HMAC-SHA256 keyed from `AUTH_SECRET` over `mini-chat:eventsub-path:v1`, so it cannot be guessed).
The Worker accepts both with the same signature and dedupe rules; any other path under `/api/eventsub/` is 404. The
private address is shown only to the owner, in `/api/dev/diagnostics` as `eventsub.privatePath`. New subscriptions
(`connectChat` and the reward subscription in `createReward`) use the private address; an enabled one still on the old
address is kept as it is until its channel reconnects chat or its reward is set up again. `eventsub.chat` and `eventsub.rewards` count the live (`enabled` or
`webhook_callback_verification_pending`) subscriptions on the old address for each origin the owner's list knows
(`PUBLIC_ORIGIN`, this request's origin and `CHANNEL_ORIGINS`). `total` is `"unknown"`, never 0, when Twitch's list fails, holds no list, takes over 5 seconds or runs past its page cap.
- Bot replies (`sendChatMessage` in `server/eventsub.ts`, `POST /helix/chat/messages` on the app token) retry a 429 twice, after 1.1 and 2.2 seconds (longer when a reset within 2 seconds needs it). When Twitch also says `Ratelimit-Remaining: 0` and `Ratelimit-Reset` is more than 2 seconds away, the app's budget is spent, so the line is dropped at once. A dropped line fails with `Twitch send chat message failed (429)` (502). A 401 keeps its single token refresh.
- Twitch requires nesszerra to have granted `user:read:chat` and `user:bot` (plus `channel:bot`)
  to this app. `/auth/login?connect=1` asks for `moderation:read user:read:chat user:bot
  channel:bot` and refuses a grant that lacks any of them.
- `connectChat` lists this app's `channel.chat.message` subscriptions, keeps one enabled v1
  webhook with the condition above (the private callback preferred, else an enabled one on the old callback), and deletes
  every other one to either callback. It creates on the private callback only when none is kept.
- Twitch allows one subscription per type and condition, whatever the callback. Both sites share
  one Twitch app, so only one site at a time receives chat. A live (`enabled` or verification
  pending) subscription with the same condition on another callback makes `connectChat` answer
  409 `{error, connectedElsewhere:<origin>}`; `{action:"connectChat", takeover:true}` deletes it
  and creates ours. Dead ones (failed, revoked) with the same condition are always deleted. A Helix
  409 on create answers the same 409 with `connectedElsewhere:"another site"`.
- The callback must be https, so a real subscription is possible only on a deployed site.
- The room re-checks the subscription at Twitch once an hour (DO alarm), and every 3 minutes
  while it is still awaiting webhook verification. Only a definite answer (missing, or a status
  other than `enabled` / `webhook_callback_verification_pending`) disconnects chat, with that
  status (e.g. `webhook_callback_verification_failed`) as the reason; a failed Helix call changes
  nothing. The room reads Twitch's subscription list up to 10 pages, stopping early on a repeated
  cursor. A channel not found in a cut-off list is "can't tell" and changes nothing too. A pending
  subscription that Helix reports `enabled` becomes connected.

Request checks, in order:
1. Headers `Twitch-Eventsub-Message-Id`, `-Message-Timestamp`, `-Message-Signature`,
   `-Message-Type` and `-Subscription-Type` must be present (400). The body is read once, max 64 KB
   (413). Only the fields the room reads are forwarded to it (chatter id/login/name, color,
   message_id, message.text cut to 512 chars, broadcaster login, and the `-Message-Timestamp` of step 3 parsed to ms as
   `timestamp`, which the room deduplicates on); fragments, badges, reply and
   cheer are dropped, so the room payload stays a few hundred bytes. A room 4xx for a validly
   signed message is acknowledged with 204 (no Twitch retry loop); only a room 5xx answers 503.
2. Signature: `sha256=` + hex(HMAC-SHA256(secret, id + timestamp + raw body)), compared in
   constant time (403). The secret is derived, not stored:
   hex(HMAC-SHA256(AUTH_SECRET, "mini-chat:eventsub:v1")).
3. Timestamp: at most 10 minutes old and at most 1 minute in the future (403). Both limits are `EVENTSUB_MAX_AGE_MS`
   and `EVENTSUB_MAX_SKEW_MS` in server/dedupe.ts, the module that also holds the room's dedupe window below.
4. Body shape: a body that is not a JSON object is 400 `Invalid JSON`; `subscription`, `subscription.condition`
   and `event` must each be an object when sent (`null` counts as left out), else 400 text `invalid_body`.
5. Message ids are deduplicated in the room for 11 minutes; a duplicate returns 204 and
   changes nothing. A record stores the message's own Twitch timestamp (the number step 3 checked) and ages from it, so
   both checks count from one value instead of one from the Worker's clock read and one from the room's arrival time.
   The window is `EVENTSUB_DEDUPE_MS` = the age limit + `EVENTSUB_CLOCK_MARGIN_MS` (1 minute), which covers the room's
   clock and the Worker->room hop against the clock step 3 read. The margin is a stated safety factor, not a measured
   one, and the window is not exactly the Worker's acceptance window: it is one margin wider. One assumption is stated
   rather than enforced: a Twitch retry carries the original `Message-Timestamp` and only the retry counters move (the
   id is documented as reused, https://dev.twitch.tv/docs/eventsub#handling-duplicate-events; the timestamp is when
   Twitch sent the notification, https://dev.twitch.tv/docs/eventsub/handling-webhook-events; neither says which fields
   a retry restamps). A retry stamped fresh passes step 3 however old the first delivery was, and no window keyed on the
   timestamp can cover it. What covers it is the game's own durable list of the command message ids it applied
   (`appliedMessageIds`, server/game.ts, the last 1 000), and that only guards the commands that run through the
   reducer (`!fight`, with its hidden aliases `!challenge` and `!duel`, plus `!accept`, `!decline`, `!rematch`). A
   `QUICK_COMMANDS` line (`!fray`, `!give`, `!pay`, `!wallet` and the rest listed in server/room-bot.ts) reaches neither, so this
   window is its only defense against a fresh-stamped retry. Ids of command messages (a line the
   room or the bot acts on; any other `!` line counts as plain chat) are kept in the
   room's SQLite table `eventsub_seen` (server/dedupe.ts, swept at most once a minute), so a redelivery
   that lands on a restarted room is still a duplicate; plain chat lines are only remembered in memory. The claim is
   released if handling throws, so Twitch's retry after a 5xx plays; the budget slots it took (the chatter's minute and hour counts and the channel's day count) go back with it (`releaseCommand`, server/chat-budget.ts). Both the takeover and the sweep forget an id only
   strictly past the window, so a row and a redelivery never disagree by one millisecond.

A `!hit` that cannot count (no boss open, or the viewer is already in the fight) is treated as
plain chat before `admitCommand`: it writes no row and takes nothing from the chatter's or the channel's command
limits. A counted `!hit` uses the limits as any command. `!boss` and `!hit` exist only in the channels where
`BOSS_CHANNELS` runs bosses, and a saved custom command with either name still wins.

Command limits (server/chat-budget.ts), so one chat can't use up the daily database rows all channels share: a chatter
plays at most 20 commands a minute and 300 an hour in a channel, and a channel at most 5 000 a UTC day, plus 200 more
that only the broadcaster and mods can use. A line past a limit answers `{ok:true, reason:"chatter_limit"}` or
`"channel_limit"` with no chat reply and is neither recorded nor played. The chatter windows are in memory; the day's
count is the ids in `eventsub_seen` plus `command_day` (the ones the sweep deleted), so it survives a restart. Reaching
the day limit logs one warning. Verification and revocation messages are never limited.

Duel limit (server/duel-day.ts): a channel starts at most `DUELS_PER_DAY` (500) duels a UTC day. A duel counts when it
rolls (`beginDuel`), so a challenge that is opened but never accepted costs nothing. At the limit `!fight`, a bot fight,
`!rematch` and a new challenge start nothing and change no money or Elo. The check comes before the busy check (so a busy
fighter at the limit gets the limit reply, not "in line") and sits in `challengeBlock` and `botFight` (server/game.ts), before
anything is written, so a bot fight that arrives on the channel's own subscription with no botId is refused too. A challenge
opened before the limit can still be accepted, and `!rematch` accepts an open challenge the same way `!accept` does, also
when the last opponent was the bot. A fight already in line when the limit is reached ends quietly (no message). The bot's
limit reply goes out at most once per 10 minutes per room: its time is `bot_status.duel_limit_at` (one small write per
reply; a silent refusal doesn't write it, but the line still costs its usual rows), so it survives hibernation. Older code ignores that column. The day can end up to
the number of open challenges over the limit. The count is `GameState.duelDay` ({day, n}), saved with the game state (no extra row),
hidden from the public state, and reset at 00:00 UTC.

Message types:
- `webhook_callback_verification`: answers 200 `text/plain` with `challenge`. Chat counts as
  connected when the subscription is `enabled` or its verification arrived (in either order).
- `notification` for `channel.chat.message`: routed by `event.broadcaster_user_login`; other
  channels, and signed-up channels that are turned off, are ignored. An event whose `broadcaster_user_id` is not the id the channel is set up with (its built-in id, or the `id` on its signed-up record) answers 204 and is dropped; the first one per channel per isolate is logged. A channel with no known id routes as before. A subscription whose `user_id` isn't
  the broadcaster reads as the PixFray bot: only messages starting with `!` reach the room (anything else
  answers 204, and outside sentry channels without reading the channel registry), and the room's reply goes back through Helix as the bot, at most 6 lines per message. The room requires `subscription.id` to match the connected subscription.
  Every message refreshes the chatter's presence (at most once per 30 s, with the Twitch name color
  for unregistered chatters). Text matching the command regex below also runs as a command; a
  rejected command is logged as a `command_rejected` event. Twitch gets no reply.
- `revocation`: if the id matches, chat is disconnected with the Twitch status as the reason;
  duels pause and open duels are cancelled. Returns 204.
- Anything else returns 204 and is ignored.

Bot replies and status (room table `bot_status`, one row):
- The Worker sends the room's replies with Helix Send Chat Message, then posts
  `{results:[{sent, reason}]}` (10 max) to the room's internal `POST /bot-sent`. The room counts
  sent and dropped replies; a drop is logged as a `warn` "bot reply dropped: <reason>" with the
  reason in words (`botDropText` in server/eventsub.ts: duplicate, slow mode, 429, ...; any other reason, such as
  `constructor`, reads as itself). Reminder
  posts do the same as "bot reminder sent" / "bot reminder dropped: ...".
- Replies the room holds back are logged as `warn` "bot reply held back: <reason>", at most once a
  minute per reason: `reply_limit` (command replies stop at 14 in 30 s; the last 4 of the cap of 18 are kept for the bot's own result and expired-challenge lines), `unknown_subscription` (a message
  from an old chat subscription). A custom command on its cooldown is counted but not logged.
- A Discord feedback or Sentry ping whose post does not go out (refused or thrown) gives its held-back count back to the ping limiter (`giveBack`, server/discord.ts), so the next ping sends it.
- `bot_busy`: before each Twitch post, the Worker takes one slot from the bot account's line budget, shared by
  every channel (20 lines per 30 s to the account, per Twitch's documented limit). The budget is one named AuthStore
  object, `bot-lines` (`botLine` RPC, `botLineFits` in server/bot-lines.ts): 18 lines per 30 s in all, counting every
  channel. Once 14 are in the window, a channel may hold at most 3 of them, and the total stops at 17. System lines
  (room results, reminders, loot) may use the 18. A channel where the bot is a moderator or VIP may send while the
  total is under 75; from 75 to 94 only with fewer than 3 of its own lines in the window; at 95 the total refuses.
  The Worker learns that from the badges on the bot's own chat messages (`botModerated` RPC; one report per channel
  per 30 min while the answer is unchanged, at once when it changes). An answer older than 2 h counts as unknown and
  uses the 14/17/18 rule. A refused line is not sent; its drop reads `bot_busy` in words (`botDropText`). If the gate
  doesn't answer within 2 s, the line is sent and a warning is logged. Quiet use writes no rows; a window of 6+ lines is saved
  as one `entries` row, overwritten each time. Up to 5 lines may be unsaved when the object restarts, so it then assumes
  5 lines were just sent: for the next 30 s 13 lines fit instead of 18 (9 replies from one channel instead of 14); moderated channels keep their 75.
- A challenge that runs out unanswered gets one line from the bot: "Challenge expired: @b didn't
  answer a within 60 s. a, try again with !fight @b". The room alarm posts it through Helix
  (counted as a sent or dropped reply); if a chat command notices the expiry first, the line goes
  before that command's reply.
- Once the stream has played a duel (its `revealAt`: the replay plus the stream delay), the bot posts the
  result: "a beat b! a 1012 Elo (+12, +$5), b 988 Elo (-12, +$3)." (the dollars each got, from duel.payout, left out for a fighter paid nothing; an unrated duel that paid lists them after its note, as "a +$2, b +$1." The opening names the duel's most notable moment, the first that applies: "a beat b in sudden death!", "a came back from 16 HP
  to beat b!" (a trailed by half a health bar or more; duel.play.behindHp), "a countered b for the knockout!", "a knocked out b in one
  blow!", "a finished b with a critical hit!", "a beat b without taking a hit!", "a beat b with just 4 HP left!" (10% or less),
  "a beat b on HP!", else "a beat b!". "Upset! " goes in front when a ranked winner was 100+ Elo below the loser. A quick duel
  stores what this needs in duel.play when it settles.) The overlay shows no winner banner, so this line is the announcement.
  The snapshot's `chat.bot` is true on such a channel. The room alarm wakes for it and posts each
  result once (`bot_reminder.results_through`). A result line the cap holds back, or whose Helix call
  failed, stays due and is retried every 5 s in reveal order until it is 2 minutes past `revealAt`, then
  skipped; a bot command also posts any due result before its own reply. On the test site, once fake chat
  (`/api/devtools/<channel>/chat`) has run, the next connect to a real Twitch subscription (`POST /chat`, from none or
  the local one) stores its time in `dev_chat.skip_through`, and the bot never announces a duel that ended by then,
  even one whose `revealAt` is still ahead; a real duel settled after the connect is announced as usual. The local
  subscription's open duels are cancelled at that connect (`chat_disconnected`), so no fake challenge expires into
  real chat. Without fake chat (always in production) a reconnect changes no result. A line Twitch accepted and then
  dropped (AutoMod, chat settings) counts as done. Alarm errors are logged and never stop the next alarm; each alarm step is guarded on its own (the tick, expired challenges, results and reminder log as `alarm:<step>`, loot as `alarm`), and a database trigger rejects any write that would make `profiles.dollars` or `style_dollars` negative. A room start clamps negative stored balances to 0 only while one of those two triggers is missing (a room from before them, or one stopped between the two creates); with both present a start reads no profile rows for this.
  The alarm's tick saves every expiry it applies (rematch locks included), so nothing past due stays stored and
  re-arms the alarm for the current moment.
  An unrated duel's line ends with its "Just for fun" text (Game rules). The pair's last ranked duel this stream ends
  "Last ranked duel between them this stream."
- `GET /api/admin/:channel` returns `botStatus` `{heardAt, heard, sentAt, sent, failedAt, failed,
  failedReason, failedText, heldAt, heldReason, recent, cap}`; the admin page shows it under Chat.
- `!fray debug` from the broadcaster, a mod or the bot answers one line: chat connected or not,
  the last command and its age, replies sent and dropped, replies used in the last 30 s, the last
  held-back reason and the reminder state ("waits until the stream is live" while its timer is parked).
  Anyone else gets "only the broadcaster or a mod can use
  !fray debug."
- `!resetpair @a @b` from the broadcaster or a mod runs the `resetPair`
  admin action: "Ranked duels reset for a and b: 5 left this stream." Anyone else gets "Only the broadcaster or a mod
  can use !resetpair."; a name with no saved fighter gets "@name has no saved fighter on this channel."
- `!charac` (a fixed name, PixFray bot only) from the broadcaster or a mod reviews viewer sprites through
  `reviewSprite` in `server/sprites.ts`, the same code as `POST /api/sprites/:channel/:id`. Bare `!charac` lists the
  logins with a sprite waiting, oldest first and never their unchecked labels ("2 waiting: @a, @b", cut to
  `MAX_CHAT_LINE` with "+N more"; "No characters waiting."). `!charac approve|reject @login` reviews that viewer's
  waiting sprite and `!charac remove @login` their approved one; words after the login on approve rename it (cleaned like
  a submission, 1-24 characters). Replies: "Approved @a's character; it's on their fighter now." (the new name instead of "character" after a rename; the viewer's own label never goes to chat) (or "they can pick it on
  their fighter page." with no saved fighter), "Rejected @a's character.", "Removed @a's character; they're back to the
  default.", "@a has no character waiting." / "no approved character.", "Character names are 1-24 characters.".
  `approve` needs a mod to have opened that exact picture (`GET /api/sprites/:channel/:id` sets `viewer_sprites.seen`;
  a replacement is a new row, unseen), else "Open @a's character on the mod page's Characters tab first, then approve
  it.", so a picture swapped after the look never goes live unchecked. If two viewer accounts (user ids) have a sprite under
  that login in the status the verb acts on (waiting for approve and reject, approved for remove), nothing changes and chat
  says "Two accounts used the name @a. Review them on the mod page's Characters tab.".
  A sprite with a walk cannot be approved from chat (chat shows no picture to check the frames): `!charac approve @a`
  replies "@a's character has a walk. Check and approve it on the mod page's Characters tab."; `!charac reject` and
  `!charac remove` still work. Anyone else gets "Only the broadcaster or a mod can review characters."
- `!fray` answers "@name, the arena's missing you! Make your fighter and join the fray: <link>", or with a saved fighter
  "@name, back to the fray! Your fighter and gear: <link>". The link opens this channel's page and always goes last.
- `!fray off` / `!fray on` from the broadcaster or a mod sets `config.botEnabled` (a config version
  noted "bot off (chat)"; the admin page's Rules, Chat bot switch is the same setting) and answers
  one line. While it's off the bot answers nothing else (including `!fray on` from viewers) and posts
  no result, expired-challenge or reminder lines; results that finish while it's off are never posted.
  Chatters still appear on the overlay. From anyone else, `!fray off` is the normal `!fray` reply.

A command older than 60 s or more than 10 s in the future (by the message timestamp) is rejected
as `stale_command`.

Status for admins (`chatStatus` in `GET /api/admin/:channel`, `/api/dev/diagnostics` and the
chat action responses):
```
{connected, status, subscriptionId, createdAt, lastNotificationAt, lastRevocationReason, checkedAt}
```

Command grammar:
```
/^!(duel|challenge|rematch|accept|fight|decline|attack|strike|heavy|heal)(?:\s+(@?[a-z0-9_]{1,25}))?\s*$/i
```
On a channel the PixFray bot reads, `!accept` is the accept word, and `!challenge` and `!duel` also work as hidden aliases (the channel's own
command names and custom commands win over them). Legacy words `!checkin`, `!changelog` and `!top` run their current action once and prefix the normal reply with "!checkin is now !daily. ", "!changelog is now !new. " or "Use !ranks instead of !top. " unless a saved custom row has the name; retired words `!pet`, `!stats`, `!look` and `!elo` answer one notice line (see Game rules) unless a saved custom row has the name. A target may carry extra `@`, trailing `,.!?;:` and invisible
characters (`@@bob`, `bob!`). The bot account is a fixed fighter, not a viewer: `!fight @bot` (also `!challenge`, `!duel`, and `!rematch` after a bot fight) starts a bot fight at once (see the bot bullet under Game rules), and `!give @bot` answers "The bot doesn't take dollars. Give them to a rival!" (not on
the `BOT_DEBUG` test site). Lines from known chat bots (StreamElements, Nightbot, the PixFray bot itself) are ignored
with reason `chat_bot`; on the `BOT_DEBUG` test site the bot account's own `!fray e2e` and sparring moves still play,
while its typed chat lines stay ignored.
`challenge` is an alias of `duel`, `fight` is an alias of `accept`, and duel needs a target. `attack` uses the player's
`defaultAbility`. The optional target is allowed on every command. `rematch` ignores it and challenges the opponent of the sender's last finished duel (`lastOpponentId` on the player, saved as `profiles.last_opponent`), with the same rules as a challenge; with no such duel the reason is `no_previous_opponent`. A rematch answered by `!rematch` is a mutual challenge, so the duel starts. If someone has challenged the sender and is waiting for an answer, `!rematch` answers that challenge instead, so it works even when the challenger was not the sender's last opponent.

### Channel point redemptions

`createPointReward` (section 2) subscribes each reward PixFray makes to
`channel.channel_points_custom_reward_redemption.add` v1 with condition `{broadcaster_user_id, reward_id}`, on the
same callback and secret. The Worker answers the verification challenge for this type like any other.
- A notification goes to the room of the event's `broadcaster_user_login` as `POST /points/redeem`, unless its `broadcaster_user_id` is not the channel's known id (the same check as chat, answered 204 and logged once). It is not gated
  on the channel being on: a paused channel still grants, so spent points never sit unmarked in the streamer's queue.
  A room 5xx answers 503 so Twitch retries; anything else answers 204.
- The room keys each redemption by its id (table `point_redemptions`, the latest 500 kept), so a retried
  notification grants nothing twice. A reward the room doesn't hold is ignored. A saved fighter (matched by Twitch
  user id) gets the reward's dollars as style dollars (`profiles.style_dollars`, capped at 1,000,000); the bot says
  "@name got $N style dollars from Title for looks, hats and build slots. Style: $total." and the redemption is marked
  `FULFILLED`. The reward's Twitch prompt reads "Adds $N style dollars for looks, hats and build slots (not pets). Save
  a fighter first, or your points come back." A viewer with no saved fighter gets "@name needs a saved
  fighter first: make one at <origin>/?channel=<login>. Your channel points were refunded (redemption <last 4 of the
  id>)." and the redemption is marked `CANCELED`, which refunds the points.
- Marking uses the broadcaster's token (`PATCH /channel_points/custom_rewards/redemptions`) after the 204. A failed
  mark counts `points_mark_failed` and logs a warning; the grant stands. Outcomes count as `points_granted`,
  `points_refunded`, `points_no_fighter` and `points_ignored`, and log under source `points`.
- A revocation goes to `POST /points/rewards {op:"revoked"}` in each room `rooms()` names; the room holding that
  subscription sets the reward's `status`.

Local testing: `cf dev` started with `MINI_LOCAL_TEST=1` (scripts/test-all.ts does this) makes
`connectChat` record a `local-<16 hex>` subscription without calling Twitch, only when
`PUBLIC_ORIGIN` and the request host are loopback. `cloudflare.config.ts` refuses to build or
deploy with that flag. Tests sign their own webhook bodies with the derived secret.

## 5. Characters and catalog

```
CatalogEntry = {id, label, url, restUrl?, frames:[Frame], fps, anchor:{x:0.5,y:1}, license, source,
                animations:{idle?:[Frame], walk?:[Frame], attack?:[Frame], ko?:[Frame],
                            jump?:[Frame], cheer?:[Frame]}, custom?:true,
                mode?:"single"|"frames", combatFallback?:"effects",   // custom uploads only
                boss?:true,                                              // built-in, only in chat boss fights
                owner?:"<twitch user id>",                               // viewer sprites only
                walk?:{url, frames:[Frame,Frame,Frame,Frame]}}            // viewer sprites approved with a walk only
Frame = {x, y, w, h}   // pixel rectangle in the atlas at `url` (or `restUrl` for non-idle animations)
```

Built-in chat bosses (the 18 `BOSSES` in `server/boss.ts`) split their atlas: `url` is `<id>-idle.png` with `frames`
and `animations.idle` (the first draw only waits for this small sheet), and `restUrl` is `<id>-rest.png` with the
`walk`, `jump`, `attack`, `ko` and `cheer` frames. The overlay loads `restUrl` in the background after the idle sheet's
`onload`, draws the idle frames for every pose until it arrives, and keeps them if it fails. Other entries have no
`restUrl` and all frames sit in `url`.

`boss:true` marks a character only a chat boss fight shows (`BOSSES` in `server/boss.ts`): the picker, `!avatar` and the
overlay's random fighters leave it out, and saving a fighter with it is 400, logged as `boss_only`.

Fallbacks: `idle` and `walk` fall back to `frames`. `combatFallback:"effects"` marks a custom upload
without attack frames; `mode:"single"` (one PNG), and any sprite with one frame, is posed by the overlay (`src/served/overlay-motion.ts`):
a walk bob and squash, an idle breath while standing, a lean toward the target with a white flash on a strike, a tilt
back on a hit, and afterimages behind a heavy strike when `fx` is on. A queued hit or strike keeps the breath or walk
until it starts, and afterimages stand upright on the floor line behind the body. Poses land on whole pixels and whole degrees,
and all of it is drawn in the overlay: nothing is stored or fetched. If `attack` or `ko` is missing, the overlay
plays an effect (flash, shake, fade) over `idle`. Static characters live in
`public/assets/characters.json`; every asset must be listed in `docs/ASSET_LICENSES.md`.
Character picker and Ranks tiles (`thumb()` in `src/dashboard/state.ts`) request a character sheet only when the
tile is near the screen (`addSprite` with `lazy`, one shared IntersectionObserver with a 200px margin). The first 12
picker tiles load at once; a picked character past them shows too, so a collapsed picker fetches 12 or 13 sheets, not 310. The `/play/`
channel rows also load at once (`lazy: false`). The collapsed grid builds only those 12 or 13 tiles; the rest are built
in short slices on "Show all", a group change or the first search (`src/dashboard/char-grid.ts`, `fighter.ts`). After
"Show all", each remaining tile loads its sheet and draws its 3D thumbnail (`src/voxthumb.ts`) as it scrolls near the
screen.

Custom characters:
- Ids match `^c-[a-z0-9-]{1,40}$`. `url` is `/api/assets/<channel>/<id>`.
- Limits (`UPLOAD_LIMITS`): PNG only, at most 24 frames, frames up to 128x128, an atlas of at most
  1,572,864 bytes, and at most 24 characters per channel.
- Stored in the room table `custom_characters(id, meta JSON without id/url, atlas BLOB, bytes,
  created_by, created_at)`.

Viewer sprites (server/sprites.ts):
- A signed-in viewer turns a picture into a sprite on the fighter page ("Your own sprite"). The browser always pixelates it
  with no AI (src/spritify.ts): src/autosprite.ts finds the subject (border colors on the top edge that stay off the
  bottom edge count as sky; a picture with no clear subject, such as a landscape, keeps all of it; one that already has a cut-out keeps its own; sky the cut left stuck to the subject, such as a cloud
  touching the top or side edge and the matching patches cut off beside the head, is dropped unless that would take more
  than 35% of the subject), then the page crops it to 56 px tall with
  at most 14 Oklab colors, adds a shaded outline and doubles the pixels. The subject finder's score on the picture
  set in `tests/fixtures/cutout/` is pinned by `tests/cutout-score.test.ts` (docs/DEVELOPMENT.md "Cutout score set").
  Tap-to-select: once a picture is loaded, the page shows it on a canvas ("Tap what should become your fighter")
  and a tap (or **Pick the subject**, which taps the picture's center) marks the point and sends the picture and
  point to a module Web Worker (`src/tap-worker.ts`). The worker loads MediaPipe's Interactive Segmenter
  (`@mediapipe/tasks-vision` 0.10.35, MagicTouch model from storage.googleapis.com, Apache-2.0) only at the first
  tap, runs it with the GPU delegate when WebGL is available and the CPU otherwise, and returns its subject
  confidence per pixel. The page cuts the sprite with that raw mask (`removeBackground(img, tap)` / `spritifyArt(img, {tap}) in src/sprite-worker.ts`
  keep pixels with confidence >= `TAP_CUT` (0.5) and drop the rest; the earlier graph-cut hint was removed because
  the raw mask scored higher: subject mean IoU 0.934 against 0.922, tests/fixtures/cutout/tap-scores.json).
  A second tap replaces the first; **Clear tap**, a new file, unticking **Remove the background**, or an AI redraw
  returns to the automatic cutout. Taps while the first load is still running share one load, and a failed load lets a
  later tap retry. If the worker, wasm or model fails, or the first answer does not come within 30 seconds, the page
  says "The tap tool could not load. Your picture uses the automatic cutout." and rebuilds automatically; later taps
  after a successful load have no timeout. A viewer who never taps downloads none of the
  tap tool: its worker chunk and wasm files are built under `/assets/build/` (`vite.config.ts` copies
  `vision_wasm_module_internal.js` and `.wasm` from node_modules) and only requested by the worker; the wasm binary
  and model are about 9 MB over the wire. The worker's own Content-Security-Policy (`WORKER_CSP` in
  server/security.ts, repeated for `/assets/build/*` in public/_headers) allows `'wasm-unsafe-eval'` in script-src
  and `https://storage.googleapis.com` (plus `blob:` for the model bytes) in connect-src; pages keep `PAGE_CSP`
  without either. `SpriteJob.tap` carries the mask to the sprite worker. An optional AI redraw goes
  through `/api/sprite/:channel/redraw` first. The steps run in a Web Worker (src/sprite-worker.ts), so the page
  stays responsive while a picture is turned into a sprite; only the latest build is shown. A mod approves it on `/admin/` (Characters tab).
  Walk ("Add a walk" on the fighter page, unchecked by default and not remembered): a walk is built and sent only
  while a tap cutout is active and **Remove the background** is on. Ticked without a tap, no pose worker or model is
  requested and Send sends the still only; once a tap cutout is ready the page loads MediaPipe's pose model from
  storage.googleapis.com (5.8 MB; the wasm runtime is the tap tool's, already cached; in its own module Web Worker), poses the source
  and the cut-out image, and builds a 4-frame walk sheet in the sprite worker. Clear tap, a new picture, unticking
  **Remove the background** or an AI redraw drops the walk and the line under the box says why ("An AI redraw can't walk. Use your picture to add a walk." after an AI redraw, "Turn on Remove the background to add a walk." when Remove the background is off, else the tap line); Send is off while the walk is
  built. The still sent is the walk's still (as previewed) and the sheet is `walk` in the POST body. A refused build
  or failed tool keeps the still and Send works.
- Ids match `^v-[a-z0-9-]{1,48}$`; each approval makes a new id, so the overlay refetches the catalog. `url` is
  `/api/assets/<channel>/<id>`, cached 60 s (no `immutable`: a mod can remove a live sprite, so browsers and the edge must drop it within a minute). Entries are `mode:"single"`, `combatFallback:"effects"`,
  `source:"viewer"`, `license:"Uploaded by <name>"` and carry `owner`. Only the owner may wear one; the page lists only
  the viewer's own.
- One live and one waiting sprite per viewer. Limits (`SPRITE_LIMITS`): PNG at most 128 by 128 px and 64 KB, 6 sends and
  3 AI redraws per viewer per UTC day, 60 AI redraws per channel per day, 6 AI redraws per account per UTC day across all channels (`AI_ACCOUNT_PER_DAY`), no more AI redraws that day after 3 failed ones per viewer, 40 waiting and 300 approved per channel. A send refused with `queue_full` or `daily_limit` leaves the viewer's earlier waiting or rejected sprite in place; a full queue doesn't count the viewer's own waiting sprite, which the new send replaces.
- Walk: one PNG of 4 frames in a row, `4*(still.width+64)` by `still.height` (at most 768 by 128 px), at most 65,536
  bytes; the POST body limit covers still plus walk. Its URL is the sprite id plus `_walk`; the catalog entry adds
  `walk:{url, frames}` only when the row is live and approved with `walk:true` (`walk_ok = 1`). Public `_walk` is
  served only then; the mod image route serves pending or live walk sheets. Approving a row that has a walk without a
  boolean `walk` is refused (`walk_unseen`); `walk:false` approves and drops the walk; reject, remove, withdraw and
  replace leave no servable walk. Still and walk are written by one INSERT and never updated; each send is a new id.
- Stored in the room tables `viewer_sprites(id, user_id, username, display_name, label, status "pending"|"live"|"rejected",
  png BLOB, bytes, width, height, ai, created_at, reviewed_by, reviewed_at, walk BLOB, walk_ok INTEGER NOT NULL DEFAULT 0)`
  (existing tables gain `walk` and `walk_ok` on open) and `sprite_usage(user_id, day, submits, ai, ai_failed)` with an index on `day`, made on open. Existing tables gain `ai_failed` on open, 0 on old rows. A row without a
  walk behaves as in 0.23.0. An old Worker or Durable Object drops `walk` on send and approves without setting
  `walk_ok`, so no walk is served until the new code approves with `walk:true`; 0.23.0 answers 404 for `_walk`.
  The test site's raw export (`/api/devtools/:channel/export`) includes `viewer_sprites` with the images; the owner's
  `/api/dev/export` leaves them out.
- The test site can give a devtools bot (`testbot_a` to `testbot_d`, never a real viewer) an approved sprite through
  the same checks and approval with `POST /api/devtools/:channel/sprite`, and remove it with `DELETE` (§2,
  docs/DEVTOOLS.md); `scripts/devtools.ts clean` removes the bots' sprites.

## 6. Game rules (game.ts)

- A duel starts with `!duel @user` (or `!challenge`). The target must `!accept` within `challengeTimeoutMs`, or the
  challenge expires. Either side may `!decline`. Challenging someone who already challenged you accepts their challenge.
- A player can be in at most 1 open duel, and the channel holds at most `maxDuels` open duels.
- Quick duels are the default (`quickDuel:true`): accepting settles the duel at once (see the quick duel rule below). The HP fight described next runs only when a config sets `quickDuel:false`; no screen does that, so it takes an admin config call.
- HP fight abilities: `strike` and `heavy` deal `damage` (+50% on a crit, rolled with the actor's crit chance); `heal`
  restores `amount`, capped at maxHp. Each
  ability has its own `cooldownMs`, plus a shared cooldown of `sharedCooldownMs` after any action.
- The first player to reach 0 hp loses. The winner returns to maxHp. The loser is KO'd until
  `respawnAt = now + respawnMs`. Elo uses K=`eloK` from `initialElo`; the winner's gain, `round(eloK × (1 − winner's
  expected score))`, is added to the winner and taken from the loser, so ratings stay zero-sum and the result doesn't
  depend on who challenged (a flawless quick win's bonus is extra). The same pair
  cannot duel again for `rematchDelayMs`.
- A quick duel (the default) is rolled at once: turns alternate, challenger first; a d6 per swing gives a crit of 50% maxHp on 6, a hit of 34% on 5, a miss on 3-4 and a defender counter of 34% on 1-2. Each of those blows is scaled by 1 + 0.2 × (2u − 1) before power and guard, with u from roll slot 5 (the room sends 144 rolls, 6 slots of 24, and a missing roll falls back to a seeded hash); sudden death still takes all remaining hp. After 12 rolls more hp wins; equal hp goes to sudden death (the next blow wins). A winner at full hp gets +3 Elo (flawless). The result stays off chat until the stream has shown it: the duel gets `revealAt` = settle time + 2200 ms + 1800 ms per roll + 500 ms + `streamDelayMs` (the channel's stream delay, 6000 by default). Until then the chat reply is only "Fight on: A (1012) vs B (988)! Watch the stream for the winner." (each fighter's Elo from before the fight, left out for an unrated duel; a duel that isn't quick says "Duel on: A (1012) vs B (988)!"), and `!ranks`, `/api/leaderboard`, `/api/profile` and `/api/looks` show both fighters' numbers from before the fight (their rank is worked out on those numbers), with full hp and no `respawnAt`; `POST /api/profile` answers with the same masked numbers. Any challenge that involves either fighter answers `result_hidden` ("That fight is still playing on stream."), the same for winner and loser, so a third viewer can't probe who lost; the pair itself gets `rematch_cooldown`. The overlay shows the knockout and the Elo change at the end of the replay (no winner banner); where the PixFray bot reads chat (`chat.bot`), it posts the result line. `/api/state`, the live websocket and the admin snapshot are not masked, because the overlay and mods need them, so anyone who opens the overlay page sees the result before the stream does. The masking keeps chat replies and ranks from spoiling the stream; it does not keep the result secret.
- Unrated duels: the room asks whether the channel is live (`currentStream`, cached 60 s) before each `!fight`,
  `!accept` or `!rematch` and passes the answer as the command's `stream`; game.ts keeps it in `state.stream`
  (`{id, startedAt}` or `null`). If Twitch doesn't answer, the last answer stays; before any answer duels count as
  live. A duel while the channel is offline is `unrated:"offline"` and pays nothing. The same two fighters get
  `pairRankedPerStream` (0 = no limit, the default) ranked duels per live stream; the next ones that stream are
  `unrated:"pair_cap"` and pay half of `winDollars` and `lossDollars`, rounded down. Only ranked duels count
  (`pairPlays` `{pair, at, stream}`, at most 2000); a new stream id drops the old plays, and plays saved before stream
  ids count toward the stream they fall in (`at >= startedAt`). The pair's last ranked duel sets `duel.lastRanked`.
  A duel where either fighter has a Twitch account under 7 days old (`NEW_ACCOUNT_MS`) is `unrated:"new_account"`.
  The reason checks run in that order: bot, offline, new account, pair limit. An unrated duel is played and shown and
  still sets the rematch lock, the KO and `lastOpponentId`, but changes no Elo, wins or losses (`ratings` deltas are
  0, no flawless bonus). The room asks Twitch for a saved fighter's account age once, when the fighter chats or
  saves, and retries after an hour if Twitch doesn't answer; an unknown age counts as old (fails open). The "Fight
  on" and result replies add "Just for fun (stream offline): no rank or dollars.", "Just for fun (a Twitch account
  under 7 days old): no Elo or dollars." or "Just for fun (PixFray bot): no Elo or dollars." or "Just for fun (ranked limit for this pair reached): no Elo, pays half,
  ranked again next stream."
- Bot fights: `!fight`, `!challenge`, `!duel` or `!rematch` aimed at the PixFray bot's fixed fighter start at once, with no accept
  step. The room sends the fighter as `botFighter` on every command on a bot channel. They are `unrated:"bot"`: no Elo,
  wins, losses or dollars, and no check-in or upgrade points change. A viewer waits the longer of 30 s and `rematchDelayMs` between bot fights (`bot_cooldown`,
  +`retryAt`). A new bot fight also waits while the bot's last replay plays on stream (`bot_busy`, +`retryAt` = that duel's
  `revealAt`). The bot is never knocked out, has no profile row, and its `Player` has `bot: true`. Level sync still applies:
  a viewer more than 10 points ahead plays with the extra levels taken off.
- An active duel with no action for its `inactivityMs` is cancelled without scoring. The timeout is the one in force
  when the duel started (`duel.rules.inactivityMs`, `duelInactivityMs` in server/model.ts, falling back to the
  channel's config for a duel saved without rules); a mod's change applies to the next duel. The room's alarm and the
  cancel use the same value. Cancelled duels return both players to maxHp.
- Upgrades (server/upgrades.ts): every win earns one point, every `LOSSES_PER_POINT` (3) ranked losses earn one, and check-ins add more (`bonus`), with no cap. `pointsFor`, `effectiveStats`, `validStats` and `upgradeRules` take the earned counts as one object (`{wins, bonus, losses}`, a profile or player fits). Points buy levels in power (damage dealt), guard (damage taken), luck (the chance a quick-duel miss lands as a hit), crit (the chance a hit becomes a crit; in an HP fight, that a strike or heavy deals +50%), dodge (the chance a quick-duel hit or crit on you misses), counter (quick duels: +counter damage, and the chance a foe's miss becomes your counter) and vitality (+4 max hp a level, ceiling +60, in both duel kinds; the duel keeps each fighter's full hp in `duel.maxHp`, heals cap there, a flawless win needs it, and blows stay sized on the channel's base `maxHp`). Levels 1-8 cost 1 point each and give 4% each (counter: 2% damage and 2% chance); the cost doubles every 8 levels (9-16 cost 2, 17-24 cost 4), and above level 8 the effect closes in on a ceiling (power, guard and counter damage 60%, luck, crit, dodge and counter chance 50%; a 4% stat at level 16 gives about 44.2%). A quick-duel swing checks, in order and each with its own roll (`rolls[k * 24 + i]`, slot k: die 0, luck 1, crit 2, dodge 3, counter 4; the room sends 120 rolls): the attacker's luck, the attacker's crit, the defender's dodge, the defender's counter. Stored levels stop at 200. The channel's `maxStatLevel` caps the levels that count in its duels; levels above it stay saved. A rank reset that leaves too few points takes levels off vitality, then counter, dodge, crit, luck, guard and power. Profiles carry `bonus` (check-in points), `checkins` and `streak`; the profile answer's `upgrades` has `points`, `fromWins`, `fromCheckins`, `fromLosses`, `lossesPerPoint`, `syncMargin` and `maxLevel`. Level sync (`syncPair`, `SYNC_MARGIN` 10): every duel (quick or HP, ranked or not) takes both fighters' effective stats (after `maxStatLevel` and the pet boost); when one build's `spentOn` is more than 10 above the other's, it drops levels from its highest stat (ties: the last in `STATS`) until it is at most 10 above. The synced stats set `duel.maxHp` and every blow and check; saved builds and the fighter page show the unsynced levels. The fighter page offers suggested builds (`PRESETS`) that fill the levels from the points; the viewer still saves. Points can be moved while the fighter is not in a duel. Hats are cosmetic; some unlock at a number of wins. A rank reset clears Elo and wins but keeps `bonus`.
- Dollars: every finished ranked duel pays `winDollars` to the winner and `lossDollars` to the loser, saved fighters only (a `pair_cap` duel pays half, other unrated duels nothing). game.ts records it as `duel.payout` and the room adds it to `profiles.dollars` once, in the same transaction (`duel.paid`). Like Elo, a payout stays out of `!wallet`, `/api/profile` and the leaderboard until the stream has shown the fight. Profiles carry `dollars` (at most 1,000,000). Check-ins give points, not dollars. A rank reset, a profile save and a re-save keep dollars; removing a viewer deletes them.
- Style dollars (`profiles.style_dollars`, `Profile.styleDollars`, at most 1,000,000) come only from channel point redemptions. They buy hats, cosmetics and build slots and are spent before dollars; they never buy a pet, `!give` / `!pay` and `giftDollars` never touch them, and they're never hidden like a duel payout. A rank reset and a profile save keep them; removing a viewer deletes them. Like dollars, they leave the public leaderboard.
- `!wallet` (also while duels are paused): "@x: $N PixFray dollars (#R richest here), P upgrade points, S-stream streak." (the rank counts the channel's saved fighters with more dollars, and shows only with some dollars; ", $S style dollars" follows when the fighter has any) Reasons: `wallet`, `no_fighter`.
- Pets and the shop (server/pets.ts): 28 built-in pets in 5 tiers, plus up to 24 uploaded per channel. A fighter owns any number of pets (`owned_items`) and brings up to 3 at once: the lead in `profiles.pet` and the others in `morePets`, at most 2, in order, and the spot each brought pet stands on in `petSpots`, at most 3 spot ids in place order (lead, 2nd, 3rd) from `behind|front|shoulder|head|above|far`, beside `pet` and `morePets`, in the profile, the saved builds, the save request, the profile answer, the snapshot players and `/api/looks`; hats can be bought too. The boosts of all the pets a fighter brings are summed and added after the channel's `maxStatLevel` cap (so 3 rare pets of one stat add up to 6 to it, and 3 legendaries up to 3 per stat): common and uncommon +1 to one stat, rare +2, epic +2 and +1 to a second stat (those use power, guard or luck), legendary +1 to 4 different stats out of all 7, rolled for each owner at purchase (`owned_items.roll`; legendaries bought before rolls existed get one when the room starts). The room finds unrolled pets through the partial index `owned_items_unrolled` (`owned_items(item_id) WHERE kind = 'pet' AND roll = ''`), so a wake doesn't scan every owned item; the index is built with `IF NOT EXISTS` on each wake, and a refused build is logged, not fatal. Each owner may reroll a legendary once for free (`owned_items.rerolled`); the new set always differs, and it's refused while the fighter is in a challenge or duel. The reroll works the same for a legendary in the 2nd or 3rd slot, and deleting an uploaded pet takes it out of every slot (on stage, in saved profiles and saved builds), closing the gap and updating the sum, and the other pets keep their own spots. Pets cost `petPrice<Tier>` dollars. Pet slots: 1 is free; the 2nd costs `petSlotPrice` and the 3rd `petSlotPriceMore`, each bought once, in order, and kept; they are paid from duel dollars only, never style dollars, and a pet slot is not a loot prize. A rank reset keeps pets and slots; removing a viewer deletes them. `syncPair` uses the summed boost; a hat whose wins aren't reached costs `hatPricePerWin` times the wins it needs. The overlay draws each brought pet at about 40% of its fighter's height on the spot the viewer chose for its place in `petSpots` (spots mirror when the fighter turns, and two pets never share a spot); epic and legendary pets sparkle, legendary pets hover. Choosing spots is free for everyone with a pet, also with one pet, and changing only spots is allowed during a duel because it changes no boost. With no chosen spots the defaults are `behind` for 1 pet, `behind,front` for 2 and `behind,front,shoulder` for 3; unknown or duplicated spot ids in stored data fall back to those defaults. When a pet is taken out or deleted the other pets keep their own spots, and when another pet becomes the lead each pet keeps the spot it stood on. Snapshot players and `/api/looks` carry `pet` and `petTier`, and also `morePets`, `morePetTiers` and `petSpots`; players also carry `petBoost`, the sum over all the pets brought.
- Cosmetics and builds (server/cosmetics.ts, drawn by src/served/cosmetics.ts): recolor (a CSS filter on the fighter), pet color (the same tints on the pet), accessories, walking trails, win effects (about 3 s over the winner when the overlay shows the result), win taunts (a speech bubble then) and titles (under the nameplate). Each kind has one config price. Owned cosmetics are `owned_items` rows; the worn ones are profile columns. Build slots: 1 free, the 2nd costs `buildSlotPrice`, the 3rd to 5th `buildSlotPriceMore` each. Each slot keeps its own loadout in the `builds` table; saving to a slot makes it the one on stream, and every build can spend the full point pool. Removing a viewer deletes their builds; a rank reset keeps them.
- `!new` (the `changelog` action): "PixFray 0.10.0: Changelog in chat. Every change: <origin>/changelog/", from `LATEST_RELEASE` in server/release.ts (`tests/changelog.test.ts` keeps it equal to the page's newest release). Reason: `changelog`. `!changelog` runs the same action once with "!changelog is now !new. " prefixed; an existing saved custom `!changelog` row wins, and both names reject new custom saves with `command_name_taken`. Fake chat returns the same reply and hint.
- `!ranks` (the `top` action): "Top N: 1. Name Elo · ..." plus "Full list: <origin>/?channel=<ch>#ranks" when it fits, or the no-champions line with the fighter-page link. Reason: `top`. `!top` runs the same action once with "Use !ranks instead of !top. " prefixed; an existing saved custom `!top` row wins, and both names reject new custom saves with `command_name_taken`. Fake chat returns the same reply and hint.
- Weekly crown lines (`server/crown.ts`): a counted ranked result ends with "+3 crown points, now <place>" and the gap to the fighter above (for 1st, to the runner-up); with compact replies, ", 3rd in the crown race". A real `!daily` adds "Crown race: ..." before its link, and drops it when the reply would pass 380 characters. The new-week line goes out once per week from the bot (`crown_said` holds the week it was said), right after the results of a ranked duel; a check-in never brings it. Results go first: while one is held back, or when a cap or the bot's shared line budget has room for only one line, the new-week line stays owed until the next ranked result. Only a duel that ends with the race in place scores; one an older version finished never does. Fake chat never posts it.
- Retired commands: `!pet`, `!stats`, `!look` and `!elo` answer one notice line and no old output, with or without an `@name` target: `!elo is retired. Use !ranks for the leaderboard.` and `!<word> is retired. See your fighter on <origin>/?channel=<ch>` (link last, or "the PixFray site" without an origin). They use the ordinary command-reply cap, obey bot-off and subscription checks, and never call the old pet/stats/look/elo replies. A saved custom row with one of those names wins; the retired names are not reserved against new custom saves. Fake chat gives the same notices (and has no `!pet` quick path). Pets, boosts, Elo, upgrades and the fighter page itself are unchanged.
- `!pay @name amount` (the `give` action; on a channel the PixFray bot reads, it's `!give` and `!pay` stays an alias; `a=` is `20`, `$20` or `all`, every dollar the giver can spend; there is no limit per stream): moves dollars between two saved fighters while the channel is live (the same Twitch check as check-ins). In order it refuses with `give_off` (config `giveEnabled` false; checked again after the live check, so a mod who turns gifts off mid-wait stops that give), `no_fighter`, `give_usage` (no target, or neither `all` nor a whole amount of at least 1), `target_not_found`, `self_give`, `twitch_error`, `not_live`, `too_few_duels` (fewer than `giveMinDuels` finished duels, `{duels, need}`), `not_enough` (`{dollars}`; also `all` with nothing to spend) and `target_full` (`{to, room}`: the receiver's wallet can't hold the amount, so nothing moves). Hidden duel results and payouts don't count yet. Success is `given` with `{amount, to, dollars}`; the command log stores the amount.
- Check-ins (`!daily`, internal action `checkin`; `!checkin` still executes once with "!checkin is now !daily." prefixed to every normal reply, including refusals; links stay last): once per live stream, not per calendar day, only while Twitch's Helix `/streams` says the channel is live (cached 60 s; a Twitch error answers "try again" and is not cached). Gives `checkinPoints` (bonus capped at 1,000,000). The streak counts the channel's streams in a row that had any check-in; one missed stream is forgiven once every 7 days. With `streakBonus`, a streak of 3, 7, 14 or 30 gives +1 more, 60 gives +2, 100 gives +3, 200 gives +5 and 365 gives +10. The reply names the streak and what is left to spend, the link last: "@x checked in, 7 streams in a row! +2 points with a streak bonus, 3 points to spend at <link>" ("@x checked in! …" on a 1-stream streak, "(free miss used)" after the points, and no spend part or link when all is spent). Reasons: `checked_in`, `already_checked_in`, `not_live`, `no_fighter`, `twitch_error`. On the test Worker, `POST /api/devtools/<ch>/live` with `{live, streamId?}` (DEV_TOOLS_TOKEN only) replaces the Twitch answer: `true` is live, `false` is offline, and `null` goes back to asking Twitch.
  Both daily words use the same ordinary bot-reply budget, without an extra line or a per-user hint tracker. Canonical `!daily` has no hint and wins before custom-command lookup; an existing saved custom `!checkin` row wins over the legacy word, like a hidden alias. Both names reject new custom saves with `command_name_taken`; existing rows remain renameable and deleteable. Fake chat keeps its quick path for both words and returns the same `reason`, `streak`, `points`, `milestone`, `freeMiss`, `total`, `unspent` and optional `test` fields, with the same hint rule on `reply`.
- Ranked play needs a saved profile (`ranked_sign_in_required`).
- Reason codes: `active_player_cap`, `challenge_not_found`, `channel_full`,
  `config_version_conflict`, `config_version_not_found`, `cooldown` (+`retryAt`), `duel_not_found`,
  `duels_disabled`, `duplicate`, `invalid_ability`, `invalid_config*`, `invalid_event`,
  `missing_message_id`, `not_game_command`, `not_in_active_duel`, `not_in_duel`, `player_busy`,
  `profile_not_found`, `ranked_sign_in_required`, `chat_offline`, `rematch_cooldown` (+`retryAt`), `bot_cooldown` (+`retryAt`), `bot_busy` (+`retryAt`),
  `respawning`, `result_hidden`, `self_duel`, `stale_command`, `target_not_found`, `unknown_subscription`, `in_duel`, `invalid_profile`,
  `target_required`, `unauthorized`, `invalid_amount`, `dollars_gifted`, `item_locked`, `invalid_build`, `max_slots`, `price_changed`, the `give` reasons above, `unknown_admin_action`, `unknown_config_field`, `wrong_opponent`.
- Fight line: stored in `game_state` as `queue: {a, b, expiresAt}[]` (missing means empty). Refusals that queue: player_busy, result_hidden, respawning, channel_full, quick fights only. Caps: 2 per challenger, 2 per target, 10 per channel. Entries last 120 s; one that runs out adds `queue_expired`, wakes the alarm at its `expiresAt`, and the bot tells the challenger once (from the alarm, also when a page read noticed it first; a chat command that notices it says it before its own reply). First in first out; blocked entries keep their place. Only the alarm opens a turn (`tick` with `openQueue`), after the result lines, and only while no result line is unsent and at least 2 bot replies fit; otherwise it retries in 5 s. Dropped without a line when duels or the bot are off, chat disconnects, a fighter leaves the stage, or chat switches from local to real.

## 7. Config and balance

The balance triggers (`server/balances.ts`) are checked once per room: after they exist, a `room_marks` row `balance_triggers` is written, and later wakes skip the check. `room_marks` is a `WITHOUT ROWID` table.

| field | default | range |
|---|---|---|
| enabled | true | boolean |
| quickDuel | true | boolean (true: accepting settles the duel at once; false: the HP fight) |
| announce | "off" | "off", "top" or "bottom" (overlay duel banner) |
| maxOnStream | 50 | 15 to 100 (characters walking on the overlay) |
| maxHp | 100 | 1 to 1000 |
| maxDuels | 5 | 1 to 5 |
| challengeTimeoutMs | 60000 | 5000 to 300000 (30000 until 2026-12-23, and a channel still at 30000 then moved to 60000 once) |
| inactivityMs | 45000 | 10000 to 600000 |
| respawnMs | 3000 | 0 to 60000 |
| rematchDelayMs | 30000 | 0 to 600000 |
| streamDelayMs | 6000 | 0 to 60000 (how far the stream runs behind chat; quick-duel results stay off chat this long after the overlay shows them) |
| sharedCooldownMs | 1000 | 250 to 60000 |
| initialElo | 1000 | 0 to 10000 |
| eloK | 24 | 1 to 100 |
| pairRankedPerStream | 0 | 0 to 50 (ranked duels per pair each live stream; 0 = no limit) |
| checkinPoints | 1 | 0 to 3 (upgrade points per check-in) |
| streakBonus | true | boolean (+1 point at a streak of 3, 7, 14 and 30 streams, +2 at 60, +3 at 100, +5 at 200, +10 at 365) |
| maxStatLevel | 16 | 1 to 200 (the highest level of each upgrade stat that counts in this channel's duels) |
| winDollars | 5 | 0 to 100 (PixFray dollars for a win) |
| lossDollars | 3 | 0 to 100 (dollars for a loss) |
| giveEnabled | true | boolean (`!pay` on or off) |
| giveMinDuels | 5 | 0 to 1000 (finished duels before a viewer can give) |
| reminderMin | 0 (30 on a new channel) | 0 (off) or 10 to 240 (the PixFray bot posts "The arena is open! Make your fighter and join the fray: <link>", without its first sentence while duels are paused, every this many minutes while Twitch says the channel is live; only while the bot reads the channel's chat. The first one is a full interval after it's turned on. The room learns the bot and broadcaster ids from the bot's commands, in `bot_reminder`). While Twitch says the channel is offline and no OBS overlay is open, this timer is parked (loot_drop.parked) and does not wake the room. A chat command, an overlay connecting or the hourly chat check starts it again, so with none of the first two it can start up to an hour after the stream does. |
| lootEveryMin | 30 (15 on a new channel) | 0 (off) or 10 to 240: minutes between automatic loot drops while Twitch says the channel is live (server/loot.ts; on every channel when `LOOT_CHANNELS` is `"*"`, else only the logins listed there, and only while the bot reads the channel's chat). The first is one interval after the room first sees the bot. While Twitch says the channel is offline and no OBS overlay is open, this timer is parked (loot_drop.parked) and does not wake the room. A chat command, an overlay connecting or the hourly chat check starts it again, so with none of the first two it can start up to an hour after the stream does. |
| lootWindowSec | 60 | 10 to 300: seconds the drop's `!loot` window stays open. Each fighter gets one roll per drop, and the bot answers it with the prize. The typos `!loor`, `!lot` and `!lott` count as `!loot`, unless the channel has a custom command with that name. A roll can find nothing (`lootNothingPct`). With no drop open, each viewer is told so once until the next drop opens (`loot_closed`), rolled or not; in a window, a viewer who can't roll (a Twitch account under 7 days old, no fighter) is told why once. Any further `!loot` is silent. When the window closes the bot posts one line: each winner and the prize, or that nobody grabbed it, then when the next automatic drop is due ("Back in about N min.", left out with no timer set or while the timer is parked); a summary Twitch refuses is tried again every 15 s for 3 minutes. A manual `!drop` opens at once, however recent the last drop was, and leaves the automatic timer alone (a moderator may open at most 10 a day per channel, counted in `loot_manual` by UTC day; the broadcaster is not limited); an automatic drop that falls due while one is open comes about 15 s after it closes. A refused `!drop` says why: "A loot drop can't open while the stream is offline.", "A loot drop is still going. Try !drop again once it flies away." (a window, its summary or an open line pending) or the line not sent. |
| lootNothingPct | 25 | 0 to 100: percent of `!loot` rolls that find nothing (no dollars, no item), taken out of the $3-8 band; the good bands keep their odds. A roll that finds nothing answers the viewer once (`@login opened the chest and found... nothing!`, compact `@login found an empty chest!`), pays nothing, isn't named in the close summary (which says so when every roll was empty), reaches the overlay as the prize `nothing` (a moth flies from the chest to the fighter), and is logged `loot -> nothing`. Capped so the good prizes always fit: at most 74% at the normal odds, 48% at streamer luck 100. |
| lootStreamerLuck | 100 | 0 to 100: percent wider odds for every prize but $3-8 on the broadcaster's own `!loot` in their channel (100: $10-25 18% to 36%, $50 4% to 8%, loot-only item 1% to 2%, common cosmetic 2.5% to 5%, rare 0.5% to 1%; $3-8 49% to 23% at the default 25% nothing; 25 until 2026-12-06, and a channel still at 25 then moved to 100 once). The normal odds with the default 25% nothing: 25% nothing, $3-8 49%, $10-25 18%, $50 4%, a loot-only item 1%, a common cosmetic 2.5%, a rare one 0.5%. Viewers and guests roll at the normal odds; the roll's `command` log row carries `luck`. Nothing in chat says it. |
| lootOwnedCommon | 25 | 1 to 500: dollars a loot roll pays when it lands on the common cosmetics (taunt, title, recolor, accessory) and the viewer owns every one for sale. Not tied to the shop prices. |
| lootOwnedRare | 50 | 1 to 500: the same for the rare cosmetics (trail, win effect), and for the loot-only items (which the shop never sells) once the viewer owns all of them. |
| lootOverlay | true | boolean (open overlays show the drop: a chest on the arena floor while its window is open, and each grab; see the loot push above) |
| bossSec | 90 | 30 to 300: seconds a chat boss fight stays open (`!boss` opens it; only where `BOSS_CHANNELS` runs bosses). Health is fixed when it opens: 220 times the distinct hitters in the channel's last boss fight, where that number of hitters is kept between 2 and 100 (2 when there was none), times bossSec / 90, so 440 to 22,000 at 90 s. One `!hit` joins; the fighter then attacks every 4 s for 10 to 30 damage, and the boss knocks out a quarter of the fighters every 2nd round (every round under 30% health), each for one missed attack. At 0 health it ends at once in the same transaction as the last hit; at timeout it leaves. Each channel opens at most 5 bosses a UTC day, one at a time, never during a loot drop or while one owes its summary, and no loot drop opens during a boss (an automatic one that falls due waits and opens shortly after). The bot posts one open line and one ending line (with `botCompact`, shorter ones), never a reply to `!hit`. Going offline, turning the bot off, a rank reset or turning PixFray off closes a fight silently with no pay. |
| bossWinDollars | 10 | 0 to 500: PixFray dollars each hitter with a saved fighter gets when chat wins (capped by `MAX_DOLLARS`). A Twitch account under 7 days old and a hitter without a saved fighter are paid nothing. The top hitter (most damage, a tie to who reached it first) gets the boss-only `slayer` "Boss Slayer" title if eligible; an ineligible top hitter passes it to the next eligible hitter. |
| bossLossDollars | 3 | 0 to 500: PixFray dollars each hitter with a saved fighter gets when the boss gets away at timeout. Nobody hitting pays nobody. |
| bossAuto | true | boolean (a boss also opens by itself while Twitch says the channel is live, a random 45 to 60 minutes after the last boss or after the timer starts: `boss_fight.auto_at`, alarm reason `boss_auto`; only where `BOSS_CHANNELS` runs bosses and while the bot reads the channel's chat. With fewer than 3 viewers in Twitch's stream answer it looks again in 5 minutes; an answer without a count doesn't hold it. Plain chat lines never reach the room, so chatters can't be counted. A boss due during a loot drop opens about 15 s after it. Offline, at the daily limit or refused, it waits a new interval. Parked with the loot timer while the channel is offline and no OBS overlay is open) |
| bossSounds | `classic` | `classic`, `deep`, `arcade`, `soft` or `off`: how the chat boss sounds on the overlay (`src/served/boss-sound-styles.ts`). Plays only while duel sounds are on (`overlaySound`, or `sound=1` in the link). `bosssounds=<style>` in the overlay link wins over it. |
| overlayShown | true | boolean (the whole overlay is shown on stream. Set only on the Control room tab, which also shows the "Hidden on stream" state; the Rules tab keeps only the Version history diff labels for it; off also when the overlay link has `show=0`: either one off hides it. While hidden nothing is drawn or played (fighters, nameplates, bubbles, duels, duel bars, banners, announcements, loot chests and coins, the chat boss, effects, the welcome fight and the debug status), the page stays transparent and drawing stops, while the overlay stays connected and the channel's duels, chat commands, loot and ranks keep working. Turning it back on shows the present moment with no replay of what happened while hidden. An overlay switch like `overlayBubbles` below, and an overlay with `arena=1` follows it within seconds. Demo overlays and the setup preview get no channel settings) |
| overlayChatText | false | boolean (what viewers type in chat shows over their fighters. Opt-in since 2027-01-03: a channel saved before then has no such key and starts off, whatever its `overlayBubbles` says. `chat=1` in the overlay link shows it whatever the switch says, and `bubbles=0` hides it whatever either says. Off, chat commands, hops, names, `!hit` and effects work as before. An overlay switch like `overlayBubbles` below) |
| overlayBubbles | true | boolean (win taunts on the overlay, and until 2027-01-03 chat messages too; off also when the overlay link has `bubbles=0`: either one off hides them. An overlay switch: one entry in `OVERLAY_SWITCHES` (`src/served/switches.ts`), the list the Control room tab, the overlay and both page parsers read (set only on the Control room tab; the Rules tab keeps only its Version history diff label), so its key needs no type or check written elsewhere. Only overlays with `arena=1` receive the config; without it the link alone decides) |
| overlayFx | true | boolean (hit glow, sparks, shake, the knockout push-in, boss splats, boss entrance particles, light, water, frost and recolor, boss jolts, the boss's red rage, boss knock-back and the landing's shock on duelists (each boss still arrives in its own way, roars and gets its sign) and win effects on the overlay; off also when the overlay link has `fx=off`: either one off stops drawing new effects, and ones already on screen finish. An overlay switch like `overlayBubbles` above, and an overlay with `arena=1` follows it within seconds) |
| overlaySound | false | boolean (the synthesized duel blips, set only on the Control room tab; the Stream setup tab no longer carries it. Opt-in, unlike the other overlay switches: it plays when the overlay link has `sound=1` **or** the channel turns it on, so an old link with `sound=1` keeps its sounds whatever the switch says and turning it off starts no new sound. `OVERLAY_SWITCHES` carries it as the one entry with `defaultOn: false`, whose link value turns a switch on instead of off) |
| overlaySize | 60 | 24 to 96 (set on the Control room tab: Small, Medium or Large, with the exact slider under More; fighter size in pixels on open overlays with `arena=1`; new links omit `size=` and follow this setting within seconds, while a link with a valid numeric `size=` keeps that size and a non-numeric `size=` counts as absent) |
| botEnabled | true | boolean (off: the bot ignores every other command and posts nothing except its one-line reply to `!fray on` or `!fray off` from the broadcaster or a mod; chatters still walk on the overlay; `!fray off` and `!fray on` from the broadcaster or a mod set it) |
| botCompact | false | boolean (off: the detailed bot lines, as before; on: short lines for the fight, result, wallet, check-in, `!fray`, reminder, challenge and loot messages, with the same words and results. Rules tab's **Duels** section, Chat bot group, "Compact bot replies", or the setup step's **Bot replies** pick) |
| petPriceCommon, petPriceUncommon, petPriceRare, petPriceEpic, petPriceLegendary | 10, 25, 60, 140, 300 | 1 to 100000 (dollars per pet of that tier) |
| hatPricePerWin | 3 | 0 to 1000 (a locked hat costs this times the wins it needs; 0 = hats aren't sold) |
| recolorPrice, petColorPrice, accessoryPrice, trailPrice, effectPrice, tauntPrice, titlePrice | 20, 15, 25, 40, 50, 10, 15 | 1 to 100000 (dollars per item of that kind) |
| buildSlotPrice, buildSlotPriceMore | 60, 120 | 1 to 100000 (the 2nd build slot, then each of the 3rd to 5th) |
| petSlotPrice, petSlotPriceMore | 100, 250 | 1 to 100000 (the 2nd pet slot, then the 3rd; duel dollars only, never style dollars) |
| abilities.strike | `{damage:20, cooldownMs:2000}` | damage 1 to 1000, cooldownMs 250 to 600000 |
| abilities.heavy | `{damage:35, cooldownMs:5000}` | same as strike |
| abilities.heal | `{amount:15, cooldownMs:12000}` | amount 1 to 1000, cooldownMs 250 to 600000 |

Values must be integers (except `enabled`, `quickDuel`, `streakBonus`, `giveEnabled`, `botEnabled`, `botCompact`, `lootOverlay`, `overlayShown`, `overlayChatText`, `overlayBubbles`, `overlayFx` and `overlaySound`, which are booleans, `bossSounds`, which is one of its five styles, and `announce`, which is text). Unknown fields are rejected, except `relayLeaseMs`,
which belonged to the removed chat relay and which older history versions still carry; it is ignored (and dropped when a config is read) so those versions can still be rolled back. A patch may contain any
subset of fields. Versioning works like this:
- The first preset was strike 10 / heavy 25 / heal 15 with `inactivityMs` 60000. A channel still at `configVersion` 1 with exactly that config moves to the current defaults when its room loads; a channel whose config was edited keeps its values.
- Shop prices were cut to about a third on 2026-10-06 (a duel pays about $4). A stored config whose price is still the old default (30, 75, 180, 420, 900; hat 10 per win; 60, 40, 80, 120, 150, 25, 50; slots 200, 400) moves to the new one once, and the state records `priceSchema: 2`. A price a mod changed is kept.
- `configVersion` starts at 1. Each successful change increments it and stores a history row, and
  the last 200 versions are kept.
- The dashboard should send `baseVersion` and, on a 409, reload and show the conflict. The setup step's quick picks send none:
  each sets only its own fields.
- The Rules tab's five editable sections (`#rules/duels|ranking|checkins|dollars|shop`) are one `<form id="config-form">`
  with one fieldset per group, spread over sections that switch without unmounting it: an edit made in one section is
  still there when you come back, one **Save** posts a single `config` action holding every change plus one note (so one
  new version), and **Discard** drops them all. The Save bar (`#config-bar`, with the note field inside it) shows on the
  five editable sections while the form is clean and turns sticky at the bottom of the window as soon as anything is
  dirty, so it follows you into History too and never covers a field. A section holding an edit or an invalid value
  says "Edited" or "Error" in
  the switcher (in words, not by colour alone), and an invalid value in a section that is closed is named in
  `#config-status` with a link that opens that section, scrolls to the field and focuses it. The sixth section,
  **History** (`#rules/history`), lists the stored versions open in the same column; its **Revert** buttons are
  `type="button"`, so they never submit the form, and post `rollbackConfig` (see §2).

## 8. Lane modules and file ownership

| Lane | Owns | Contract |
|---|---|---|
| A (backend core) | `server/worker.ts`, `server/http.ts`, `server/channel.ts` with `server/room-*.ts`, `server/auth.ts`, `server/game.ts`, `server/eventsub.ts`, `cloudflare.config.ts`, `tests/` (the core tests) | This file |
| B (UI) | `index.html`, `admin/index.html`, `src/` (with the overlay modules in `src/served/`), the `vite.config.ts` inputs and served modules step | Sections 2, 3, 5, 7, 9 |
| D (uploads) | `server/uploads.ts`, `public/assets/characters.json`, assets, `docs/ASSET_LICENSES.md` | Section 5 and the signatures below |
| E (developer) | `server/developer.ts`, `server/ranklog.ts`, `server/backups.ts`, `admin/dev/index.html`, `src/dev.ts` | The signatures below |

The channel Durable Object is split along these seams; each room module takes the `ChannelRoom` as its first argument:

| File | Holds |
|---|---|
| `server/channel.ts` | `ChannelRoom`: storage and schema setup, headers and limits, state load and save, the live sockets and looks push, `alarm()` |
| `server/room-routes.ts` | `route(room, request)`: the DO's paths in one `ROUTES` table plus `PREFIXES`; `ADMIN_ACTIONS` and `ADMIN_PAYLOADS` tables for `POST /admin`; profile save, sprites, `/leaderboard` route (`?top=N` returns the first N ranked rows; the board is `server/room-leaderboard.ts`) |
| `server/chat-budget.ts` | `isCommand`, `admitCommand`: which chat lines are commands, and the limits per chatter and channel (§4) |
| `server/bot-words.ts` | `matchBotWord`: the command a line read by the bot is; aliases, legacy and retired words |
| `server/room-bot.ts` | `botCommand` (the one `BOT_TARGET_ACTIONS` check), `QUICK_COMMANDS` shared by the bot and dev chat, `processChatMessage`, result and expiry lines |
| `server/room-commands.ts` | a channel's own text commands and counters: the mod page's list and edits, and their chat replies |
| `server/client-network.ts` | `clientNetwork`: the key the per-client socket cap counts by |
| `server/room-economy.ts` | `checkin`, wallet, `give`, shop `buy` and builds, pets, `settleDuels` (dollars, then crown points), the live-stream lookup |
| `server/crown.ts` | the weekly crown race: `recordCrown`, `standings`, `champion`, `crownBoard`, `newWeek`, `setCrownOut`; tables `crown_points` (two rows per counted duel, kept for this week and the last), `crown_said`, `crown_out` (fighters a mod took out), `crown_totals` (one row per fighter and week, for this week and the last) and `crown_fold` (the time up to which fights are counted in the totals); the last two are rebuilt from `crown_points` and never exported |
| `server/tracker.ts` | `trace`, `count`, `noteAlarm`, `settleCounts`: one JSON line per trace in Workers Logs; the room's `error_log` tail and one `daily_stats` row per day (counters batched in memory, saved after an alarm, every 10 s after a request and every 30 s while busy). With the optional `ANALYTICS` binding each stored trace of a busy source (`alarm`, `duel`, `chat`) is also one Workers Analytics Engine data point, at most 1,000 a day per busy source and room (so at most 3,000 a room), and the busy sources then keep only 50 SQLite rows a day (300 without it). A data point is the index channel, blobs source, message and channel, and doubles `lateMs`, `inMs`, `ms`, `run`: no context JSON, because Analytics Engine keeps rows 3 months and can't delete one, and a duel event's context names the fighters. Busy messages are fixed texts (event types, alarm reasons). `room`, `worker`, `command`, `warn` and `points` traces name viewers (`<login> loot -> <outcome>`, `restoreRank` with user ids) and never go to Analytics Engine; they are stored as before. `store=false` traces stay in Workers Logs only |
| `server/edge-cache.ts` | `edgeCached` (section 2, edge cache), `EDGE_TTL`, `EDGE_STALE`, `restampState` |
| `server/access.ts` | `access(env, user, channel, read, after?)`: owner, broadcaster, or a moderator Twitch confirmed in the last minute (the minute starts when Twitch is asked, so an answer slower than that is used once and not kept); the verdict write is handed to `after` (the answer does not wait, and the Worker reports a failed one) or awaited; a 429 from that lookup blocks new lookups for the channel in this isolate (`modLookupBlockedUntil`, memory only, see the caches paragraph below) |
| `server/platforms.ts` | `PlatformId`, `PLATFORM_IDS`, `PLATFORM_CAPS`, `parseChannelKey`, `formatChannelKey`, `channelPlatform`, `channelSlug`, `isValidChannelKey`, `CHANNEL_KEY_PATTERN`, `CHANNEL_ROUTE_PATTERN`, `decodeChannelKey`, `channelKeyOf`, `userPlatform`, `userIdPlatform`, `platformUserId`, `isPlatformEnabled`, `platformLoginSource`, `platformLoginMax`, `platformLoginPattern`, `platformTargetPattern`, `isValidPlatformLogin`, `asPlatformId` |
| `server/chat-adapter.ts` | `NormalizedChatEvent`, `toRoomBotMessage` (the BotMessage shape the room already reads), `ChatAdapter` (sendChat, checkSubscription, liveStream, accountCreatedAt, connectChat, disconnectChat, channelUserId), `getChatAdapter`, `registerChatAdapter` (the default Twitch adapter wraps the existing EventSub/Helix helpers), `lookupAccountAge`, `subscriptionCheckDue`, `checkChannelSubscription`, `sendChatTo` |
| `server/ingest.ts` | Local bridge webhook: `issueIngestSecret` / `rotateIngestSecret` / `readIngestSecret` / `clearIngestSecret`, `signIngestRequest`, `verifyIngestRequest`, `parseIngestPayload`, `ingestBotMessage`, `handleIngest` (`POST /api/ingest/:channel`) and `ingestSecretAction` (admin action `ingestSecret`) |
| `server/local-chat.ts` | `runLocalChat` (shared by `/dev-chat` and `/ingest-chat`) and `ingestChat` (Worker-only room route that runs one bridge line and returns the bot's reply lines) |
| `server/profile-elsewhere.ts` | `fightersElsewhere`, `fighterIndex`, `FIGHTER_INDEX_MAX`, `FIGHTER_INDEX_MS` (the viewer's look on their other channels, same platform only) |
| `server/request-auth.ts` | `requestReads(request, env, channel)` (`""` is the signed-in account's own channel): a signed-in channel request's session, owner, channel and cached mod records in one AuthStore call; `signedInRecords`, `storeReads`, `Reads`, `isPublicRead` (true for a GET whose answer is the same for everyone while the channel is on) |
| `server/own-admin.ts` | `ownAdmin(request, env, url)`: the bare /admin/ redirect to the signed-in streamer's own channel |
| `server/sprite-logins.ts` | `!charac` lookups by login: `spriteOfLogin`, `loginCount`, `waitingLogins` |
| `server/sprite-ai.ts` | the room's daily sprite counters: `usage`, `aiLeft`, `takeAi`, `refundAi`, `aiFailedLimit` |
| `server/backups.ts`, `server/backup-workflow.ts` | `backupTargets`, `backupOne`, `pruneBackups`, `backupChannels` (serial: the owner's run and the cron without the Workflow), `writeBackup`, `listBackups`, `readBackup`; `BackupWorkflow` (exported from worker.ts), `BACKUP_RETRY`, `startBackupFlow(flow, at)` |
| `server/ratelimit.ts` | `limitWrite` (the route's check: `writeLimit`, and the off and on switch past the daily total), `writeLimit` (the `WRITE_LIMIT` binding, else the AuthStore shard), `siteAiLimit` and `accountAiLimit` (always the AuthStore shard, fail closed, via `aiDailyLimit`), `hit`, `dailyHit`, `authShard`, `shardOf` |
| `server/setup-steps.ts` | the owner page's sign-up steps: `opensStart`, `countStep` (after the response; a failure is only logged), `addStep` and `sumSteps` (AuthStore rows `steps:<UTC day>`, kept 31 days), and each room's `setup_steps` table (`markStep`, `readSteps`: the first overlay and first finished duel; `overlayProgress`: the setup page's overlay count and first time) |
| `server/error-report.ts` | `reportError(env, error, tags)`: one scrubbed, rate-limited error to Sentry (the optional `ERROR_REPORT_DSN` Worker secret; unset sends none), called by `logRoomError` and `logWorkerError` |
| `server/turnstile.ts` | `turnstileOn(env)`, `verifyTurnstile(env, token, ip)` (section 2, `/auth/login?signup=1`) |
| `server/security.ts` | `PAGE_CSP`, `START_CSP` (PAGE_CSP plus `https://challenges.cloudflare.com` in `script-src` and `frame-src 'self' https://challenges.cloudflare.com`, for `/` without `?channel=` and `/start/` with an onboarding query), `OVERLAY_CSP`, `API_CSP`, `secure` |
| `server/sentry.ts` | sentry mode (section 2, Sentry record and step 2 rules): `sentryChannels`, the sentry tables, `recordSentryChat` (the live check, the upsert, `checkRules`), `sentryList` (with `pings` and `settings`), `sentrySettings`, `setSentrySettings`, `sentryForget` |
| `server/loot.ts`, `tests/loot.test.ts` | loot drops (server/loot.ts): `rollLoot` (the odds, the owned and sold-out rules), `lootSummary`, `lootChannels` (`LOOT_CHANNELS`, where `"*"` means every channel) and `lootRuns(env, channel)`, the check the room, the worker and the timers share; the `loot_drop` (the open window, the next automatic drop, the open line in flight and any summary still owed to chat) and `loot_roll` (one row per fighter per drop, plus the no-pay markers in `LOOT_MARKERS`) tables live in channel.ts, and the chat and timer paths in room-bot.ts (`!loot`, `!drop`, `postLootClose`, `postLootOpen`) |
| `server/boss.ts`, `server/room-boss.ts`, `tests/boss.test.ts`, `tests/channel-boss.test.ts` | chat boss (server/boss.ts): the 18 catalog bosses, the fixed health rule, the 10 to 30 damage roll, when the boss strikes and whom, `bossChannels` (`BOSS_CHANNELS`, where `"*"` means every channel), `bossRuns(env, channel)`, the open/win/timeout chat lines and the Boss Slayer eligibility; `server/room-boss.ts` holds the fight's SQLite tables, the one-fight and 5-a-day checks, the `!boss`/`!hit` paths (`!hit` non-counting fast-path before `admitCommand`), the 4 second combat rounds (`postBossRound`, run by the alarm, one `boss_fight` row each), the atomic close and payout, the owed ending line with retries, silent cancels, the loot mutual exclusion and `bossShow` pushes |
| `server/sentry-rules.ts`, `server/discord.ts` | sentry rules (`sentryFeatures`, `sentryRules`) and the Discord ping and notices, each one embed with no content line (`sendSentryPing`, `pingLimiter`, `sentryPingEmbed`, `sentryStatusEmbed`, `sentryUsageEmbed`) |
| `server/feedback.ts`, `tests/feedback.test.ts` | the !feedback command: the feedback and feedback_uses tables, text cleaning, limits, the list for the owner route and the Discord notice limiter |
| `server/terms.ts` | `TERMS_VERSION` (the one terms date constant), `TERMS_MS`, `termsKey`, `isCurrentOrNewer`, `needsTerms`, `readTerms`, `saveTermsAgreement` (once per version, compare-and-set, newer never overwritten), `listTermsMap` (`list("terms:")`, null when the listing fails), `isChannelBroadcaster`, `adminTermsFields` (`termsNeeded`/`termsVersion` for the mod page, one read only for the channel's own broadcaster), `agreeTermsAction` (`agreeTerms` POST) |
| `server/room-shared.ts` | Row and message types, profile reads and writes, `looksLogins` (the login list of `/looks`), `own`, `errorText` |
| `src/served/overlay.ts` | Overlay entry; `overlay-stage`, `-sprites`, `-move`, `-duels`, `-fx`, `-draw` (looks the open duels up once per frame and hands them to `-move`), `-frame` (text width cache, `sceneIdle`, `createDrawLoop`: the draw loop stops on an empty, still stage and `wake()` in `overlay-stage` or a 250 ms check restarts it), `-sync` (version reload), `-demo`; `crowd.ts` stage spacing (`FIGHTER_SPACE`, `stageFit` for `stageCap()` in `overlay-stage`, `openSpot` where `spawn` puts a newcomer, `separate` the per-frame push-apart in `-draw`, `stillWalking` its walk-or-stand check after the push, then `-draw` draws back to front by lane, `walkStep` the free walker's frame step in `-move` (stroll to a random spot on its own floor, `ownFloor`: `roomGap` short of its neighbours and clear of duels; rest there, then pick the next; at most one turn every `TURN_EVERY` ms) and `keepOnStage` its walls); `lookalikes.ts` recolour families (`LOOKALIKES`, `familyOf`, `pickAvatar`: the random character `spawn` in `overlay-stage` gives a chatter without a chosen one skips every family on stage); `pixels.ts` canvas helpers (`opaqueBox`, `drawGrid`, `Frame`), also used by `src/ui.ts`; `steady-head.ts` (one-time per-sheet steady head measurement and lying KO head end detection, re-exported via `hats.ts` and shared with `src/ui.ts`); `pet-motion.ts` (per-player `WeakMap` motion for riding pet body carry and KO hop-off, floor pet walk rhythm and blow reactions, 260 ms eased place moves and `overheadLift`, and cape/scarf/wings swing) |
| `src/served/overlay-labels.ts` | places name tags: two rows, sideways nudge, stable order; `findFloatSlot`: free spot for floating text |
| `src/served/overlay-boss.ts`, `src/served/overlay-boss-entrance.ts`, `src/served/overlay-boss-entrances.ts`, `src/served/overlay-boss-entrances-extra.ts`, `src/served/overlay-boss-particles.ts`, `src/served/overlay-boss-props.ts`, `src/served/overlay-boss-props-extra.ts`, `src/served/overlay-boss-name.ts`, `src/served/overlay-boss-shock.ts`, `src/served/overlay-boss-sounds.ts`, `src/served/boss-sound-styles.ts`, `src/served/overlay-boss-strike.ts`, `src/served/overlay-boss-paint.ts`, `src/served/overlay-boss-layout.ts`, `src/served/overlay-boss-rules.ts` | chat boss overlay: state and timeline, the shared entrance player and one description per boss (Golem, Frost Dragon, Ancient Treant, Shuten Oni, Eight Head Serpent, Bronze Giant) plus the plain drop fallback, shared particles, pixel-grid props, big name treatments and entrance sounds, the fight up close (places around the boss, strikes, knockouts, rage), the painted boss body, tomato, sign and ending text, and the pure entrance/rules constants and `demoBossFor` for `boss=<id>` |
| `src/served/look-queue.ts`, `tests/look-queue.test.ts` | The overlay's saved-look queue for `/api/looks`: batches of 20 logins every 2 s; socket up, chat asks only for a missing or stale look and one shared 15 min refresh covers the rest; socket down, a 5 min cache and a minute re-ask for on-stage viewers; retry after 10 s; and the push-wins rule for in-flight answers |
| `src/intro/main.ts` | `/play/` entry (intro/index.html): the live 3D ring. Each fighter is its idle picture (`/assets/idle/<id>.png`, about 30 KB for all six), not its sheet. `chat.ts` the example chat, which owns the duel's clock and works without WebGL; `duel.ts` the sample duel's timeline (`duelAt`, `readCommand`); `page.ts` the loader and shared page helpers, `film.ts` the post-processing pass, `world.ts` the arena scene |
| `src/admin/characters.ts` | Uploads; takes `formatBytes` and `LIMITS` from `src/served/atlas.ts` |
| `src/admin/sections.ts`, `src/admin/sections.css` | The mod page's one shared section switcher (`mountSections`), used by the Players, Rules, Characters and Stream setup tabs: a `nav.sec-nav` of `a.sec-link` per section, one `.sec-pane[data-section]` visible at a time, `#<tab>/<section>` in the hash (docs/PAGES.md "Mod page sections"), the last section per tab for this visit, and each section's word badge (an edit or an error on Rules, a pending count on Characters, steps or chat state on Stream setup). Built once and only updated on redraw, so a snapshot never rebuilds it or moves focus; it sends no request and changes no permission |

`ChannelRoom` keeps the `game_state` row in memory (`stateCache`): `readStoredState` and `readState` select it once per
instance, and `readState` hands each caller a `structuredClone` of the normalized state, so a caller may change it and
only `writeState` saves it. `writeState` keeps the state it saved, normalized the way `readState` rebuilds it from the
text (`normalizeGameState` copies through JSON), so the read after a write is a cache hit with no parse. Any transaction that may call `writeState` goes through `room.transaction(fn)`, which wraps
`ctx.storage.transactionSync` and drops the cache when `fn` throws, so a rolled-back write is never read back (a unit
test checks no other server file calls `transactionSync` beside `writeState`). `scheduleAlarm` skips `setAlarm` when the
target equals the one this instance last set (`alarmAt`), and skips `deleteAlarm` when it already cleared it: each call
writes a storage row. `alarm()` resets `alarmAt` first, so the first schedule after a wake always writes; no `getAlarm`
read is added per command.

AuthStore (server/auth.ts) is called over Durable Object RPC (`authStub(env, name)`); its `fetch` routes (`/entry`,
`/consume`, `/hit`, `/daily`, `/list`) stay as the HTTP form of the same methods for the deploy window and the tests.
`AuthApi`: `read(key)` (a session with its sign-out generation applied), `readSignedIn(key, channel)` (RPC only, `session:` keys only: that session, the owner record, `channel:<channel>` and, for a live session, `mod:<channel>:<user id>`, by key; `""` is the account's own channel, and `broadcaster:<channel>` comes along when no verdict is kept, they are not the site owner and it is not their own channel), `write(key, value, expires, was?)` ->
`{ok:true} | {ok:false, error, status:400|409|413}` (with `was`, the value the caller read, it saves only while that is still the live value, else 409), `remove(key)`, `take(key)` (read once, the old `/consume`),
`hit(key, limit?, windowMs?)`, `daily(key, limit)`, `list(prefix)` (only `channel:` and `terms:`), and `addStep(step)` and `sumSteps()`
(the sign-up steps, RPC only); each that takes a key throws `Invalid key` for an
empty key or one over 200 characters. `record()` and `consume()` keep their behavior: a rejected call rejects, a
refused write throws `Auth storage unavailable`. Objects: `auth` holds every durable key (`session:`, `sessgen:`,
`channel:`, `broadcaster:`, `modsconnected:`, `fighters:`, `mod:`, `bot:twitch`, `owner:`, `app-token:twitch`, `terms:`), so no
data moved. Rate-limit counters carry nothing long-lived and go to `auth:0` .. `auth:7` (`authShard`, FNV-1a of the key
mod `AUTH_SHARDS`): `writeLimit` (`w:<user>`, fails open), `siteAiLimit` (the single `ai:site` key, so the cap stays
global; fails closed) and `accountAiLimit` (`ai:user:<twitch id>`, the same fail-closed rules, across every channel). Sign-up step counts go to `steps`. Per-isolate caches: `bot:twitch`, `owner:<login>` and `modsconnected:<login>` in `record()` for 5 minutes (a missing record
isn't kept; a write in this isolate replaces the copy), the app token in `appToken`, the moderator-lookup 429 block (`modLookupBlockedUntil`, memory only), and the registry above.
ChannelRoom keeps `stub.fetch`: its routes read the channel and user from the internal headers and the body from the
request, and the internal-only calls (backups' `/dev/backup`, EventSub delivery, developer.ts reads) go through the same
routes, so RPC wrappers would only rebuild a Request around the same dispatch; an RPC call and a fetch each count as one
Durable Object request.
Keep these signatures; worker.ts and the room modules call them.
A request to a channel route with a session cookie makes one `readSignedIn` call (`requestReads`) and uses the answer
for that request only; the owner record and the channel state still come from the per-isolate copies while those are
fresh. When the call rejects (an AuthStore from before the method, during a gradual rollout, or one that is down) the
Worker reads the records one by one as before. Requests without a session cookie, and the dev token, never make it. A public read (state, live, looks, catalog, pets, one picture, the shop list, the public leaderboard) of a channel that is on makes none; a paused channel's read still asks who it is, and `/api/channels` and `/api/picker` never ask. The one exception is a request that carries only the old session cookie: it may be looked up once, to move it to the new name.

```js
// server/http.ts (Lane A): shared by the Worker routes and the rooms
export const json(data, status = 200)            // no-store, nosniff
export const refuse(status, reason, error?)      // -> {ok:false, reason, error}
export const httpError(message, status, extra?)  // an HttpError the Worker's catch answers with that status
export async function readBody(request, limit)   // raw bytes; 413 past limit
export async function bodyJson(request, limit?)  // a JSON object ({} for an empty body); 400 or 413 otherwise
export async function bodyOr(read, tooLarge, invalid?)  // bodyJson's failure as a refusal
export const png(bytes, cache), postJson(body), toBase64(bytes), fromBase64(text), concat(parts)

// server/uploads.ts (Lane D)
export const UPLOAD_LIMITS, CUSTOM_ID;
export async function handleUploads(request, env, c)
//   c = {user, owner, channel, id, url, bodyJson(request, limit), access():Promise<roles>, roomFetch(path, init?)}
export async function handleRoomAssets(room, request, {path, channel})  // DO: GET /catalog, /asset, /asset/:id
export function ensureUploadSchema(sql)                                // called from the ChannelRoom constructor
export function customUsage(room)                                      // -> {count, limit, bytes}

// src/served/upload.ts (Lane D, browser): the admin page mounts it
export async function mountUpload(root, {channel, usage, limits, items, refresh})  // -> {destroy()}

// server/developer.ts (Lane E)
export async function handleDeveloper(request, env, c)
//   c = {user, owner, fresh, url, path, bodyJson, roomFetch(channel, path, init?), chatAction(channel, action), waitUntil(promise)}
export async function handleRoomDeveloper(room, request, {path, channel, url}) // DO: /dev/diagnostics, /dev/logs, /dev/stats, POST /dev/log
export function ensureDeveloperSchema(sql)
export function logRoomError(room, error, context)                     // never throws
export async function logWorkerError(env, error, context)              // never throws
```

```ts
// server/points.ts: channel point rewards. Worker side: createReward(env, {channel, title, cost, dollars, origin, url}),
// deleteReward(env, {channel, rewardId, subscriptionId, url}), markRedemption(env, redemption, status); room side:
export function ensurePointsSchema(sql), pointsView(room), redeem(room, redemption, {maxDollars, origin})
export async function handleRoomPoints(room, request, {path, channel, maxDollars}) // DO: GET /points, POST /points/redeem, /points/marked, /points/rewards
export function parseRedemption(event), rewardProblem(title, cost, dollars), pointsLoginUrl(channel)
```

Browser input is parsed once where it arrives, in the style of `server/parse.ts` (each parser returns
`{ok:true, value}` or `{ok:false, error}`):

```ts
// src/served/parse.ts (Lane B, served as /parse.js): the /api/live socket and /api/state, /api/looks,
// the overlay's saved chat looks in localStorage and the demo's postMessage
export function parseArenaSnapshot(value), parseLooksMessage(value), parseLook(value), parseCosmeticSettings(text),
  parseDemoMessage(value), keepGood(list, kind, parse), warnOnce(kind, error)
// parseDemoMessage answers null for a message with no demoPaused field (a browser extension's), which the demo
// ignores without a warning; one with a demoPaused that isn't true or false still warns once
// src/served/text.ts (Lane B, served as /text.js): the overlay's pure helpers, kept off the canvas for Node tests
export function channelKey(value), parseCap(value, fallback = 100), effectiveCap(urlCap, serverMax), parseCommand(text), sanitizeColor(value),
  stripExtraMarks(text), truncateText(text, max, ellipsis = ""), clipName(text), readableColor(hex, minContrast?),
  overlayVersionFromUrl(url), overlayVersionFromHtml(html)
// src/parse.ts (Lane B, bundled into the pages): /api/session, /api/access, the fighter page's profile, shop, state
// config, leaderboard and stored draft, the mod page's /api/admin and snapshots, the owner page's lists
export function parseAnswer(r, parse, kind)  // an ok answer whose body fails -> {ok:false, data:{error: UNREADABLE}}
export function acceptedUnreadable(r)        // true for that case (a 2xx it couldn't read): the write may have gone through
// the fighter page's profile save and shop purchase then say so and keep the button off, so a purchase can't run twice
// src/ui.ts: shared page helpers ($, on, busy, api, dataTable, setStatus, tabKey). src/admin.ts and src/dashboard.ts are
// the entries; each tab lives in src/admin/ (stream, arena, rules, characters, channel, control-room) or src/dashboard/
// (fighter, picker, shop, ranks, save), with the page's shared state in its state.ts and the mod page's four layered
// tabs sharing mountSections in src/admin/sections.ts
```

`roomFetch` adds the internal secret and channel headers. `room.ctx.storage.sql` is the DO's SQLite.
Use SQLite DOs only, and nothing outside Cloudflare Free.

## 9. Tests and build

```
bun run check              # format:check + lint + typecheck + test:unit, side by side (CI, deploy.yml)
bun run check:fast         # format:check + lint + typecheck (pre-commit hook; pre-push runs test:unit; both skip exact files that passed)
bun run check:changed      # after an edit: check:fast plus the unit tests the edited files can change; else all of check
gitleaks git --config .gitleaks.toml --redact .   # secret scan; CI scans the whole history on every push
bun run audit              # bun audit --audit-level=high; CI fails on a high or critical advisory
                           # format, lint and types run on Bun 1.5.0; tests, build and deploy run on Node (docs/DEVELOPMENT.md)
bun run format             # bun fmt (.oxfmtrc.json); format:check only reports
bun run lint               # bun lint, type-aware, warnings fail (.oxlintrc.json)
bun run typecheck          # bun check on the five strict programs, then bun scripts/strict-check.ts, which fails a
                           # TypeScript file in no program, a strict option off, a .d.ts in a program, and
                           # @ts-nocheck or an eslint-disable / oxlint-disable comment (docs/DEVELOPMENT.md)
bun run test:unit          # node --import ./tests/register.ts --test "tests/*.test.ts"
bun run build              # production build ("Build complete"; ignore the Docker error)
bun run build --mode test
node tests/build-versions.ts   # after a build: each served module is at the output root, and every reference
                                # between them and from public/*.html carries the same ?v=<10 lowercase hex>
node tests/page-assets.ts      # after a build: the built pages' design sheet (hashed under /assets/build/); build-versions runs it too
bunx cf dev                # local only; reads .dev.vars. Never deploy from a lane.
bun run test:all           # everything below, in order (scripts/test-all.ts)
bun run test:staging       # the deployed test site, no browser (tests/staging-check.ts); not in test:all
bun run test:staging:overlay  # one headless check of the deployed demo overlay (tests/staging-overlay.ts)
bun run test:prod          # read-only production smoke test (tests/prod-check.ts); --expect-commit,
                           # --expect-version, --no-expect, --version-id, --wait, --page-wait; not in test:all
bun run deploy:test        # node scripts/deploy.ts --mode test: clean tree, live commit an ancestor of HEAD
                           # (--force, --dry-run), tag main-<sha7>/branch-<sha7>; deploy:prod for production
node scripts/deploy.ts rollout start [--percent 10] [--mode test]   # gradual: upload a version, check its secrets,
                           # split traffic; then rollout status | check | step --percent N | promote | rollback
node scripts/logs.ts       # Workers Logs: --mode test, --profile P (else CF_PROFILE), --version <uuid>, --errors
bun run release:cut        # release PR only: roll changes/*.md into package.json, CHANGELOG.md,
                           # changelog/index.html, server/release.ts and bump once (--dry-run, --date YYYY-MM-DD)
```

- A PR adds one `changes/<slug>.md` fragment instead of bumping (`changes/README.md`, docs/LIVE_FIX.md "Versions").
  `tests/changelog.test.ts` parses every fragment and runs `consistencyProblems` (scripts/lib/changes.ts) on the repo
  files and on `cutRelease` output; `pendingFragments(dir)` lists unreleased fragments.
- `scripts/deploy.ts` keeps its rules in `scripts/lib/deploy.ts` (`parseDeployArgs`, `dirtyFiles`, `localRefusal`
  with `fragmentRefusal` (pending fragments refuse production, full deploy and `rollout start` alike; staging never reads them), `fetchOrigin`
  (no prompt, 30 s limit), `deployTag`, `parseDeployments`, `parseVersion`, `liveCommit`, `ancestry`, `decide`),
  covered by `tests/deploy.test.ts`.
- The traffic planners live in `scripts/lib/rollout.ts` (`planDeploy`, `planRollback`, `mainVersion`,
  `findVersionByTag`, `missingSecrets`), re-exported by `scripts/release.ts` for the GitHub job, so both flows plan
  the same splits. `planDeploy` keeps the newest split's version order when raising a share (Durable Objects already
  on the new version stay there); `planRollback` during a split goes back to the version that served before it.
  The rollout's own rules (`parseRolloutArgs`, `splitRefusal`, `changedSince` (traffic moves only when the newest
  deployment is the one planned from), `raceAfterCreate` and `restoreCommand` (what a create replaced inside the
  window `changedSince` can't close, named after it with the command that puts it back; the list is read once more
  before a split is called missing, and a read that fails there is said as a failed read, not as a missing split; a
  lost entry whose shares no create can express is described in words),
  `readDeployments` and `deploymentsListArgs` (the deployments list read without the command's exit: a `cf` failure or
  unreadable output comes back as nothing, so the run after a create reports instead of ending),
  `ourDeploymentId` (which deployment the create made: what `cf` printed, else the single newer entry matching the
  versions and message sent, so another session's deploy is never named as ours), `shown` (how a `cf` command is
  printed, shared by the dry-run lines and the restore line), `guardChanged` (`rollout start`
  plans only from the deployment the deploy
  guard checked), `replacedBy` (deploys a full deploy replaced during its build),
  `rollbackRefusal` (a bare rollback undoes only a rollout), `rollbackCommand` (the rollback that runs now: bare, or
  `--version` when a bare one would refuse; `rollout status`'s undo line), `checkFailureHint` (the rollback `rollout
  check` suggests: the same command, and where a bare one refuses also the `--force` form), `versionLine` (a version's line, with the commit from its tag
  when it has no `BUILD_COMMIT` binding, via `commitFromTag` in `scripts/lib/deploy.ts`), `lifecycleExports`, `lifecycleRefusal`,
  `lifecycleFailure`, `uploadArgs`, `splitArgs`, the cf output parsers) are covered by `tests/rollout.test.ts`.
  `tests/dev-release.test.ts` keeps its GitHub-job tests; the job's rollback during a split changed with
  `planRollback` (now the version that served before the split). Both rollback paths refuse a target missing
  `AUTH_SECRET` or `INTERNAL_SECRET` before moving traffic: `tests/release-tools.test.ts` (`scripts/deploy.ts`)
  and `tests/dev-release.test.ts` (`scripts/release.ts`, which warns and moves when the target can't be read).

- `bun.lock` downloads every package from `https://registry.npmjs.org/` (an entry's URL may also be empty, the
  default registry); `tests/lockfile.test.ts` fails on any other host, such as a local mirror's.
- `test:staging` reads `MINI_BASE_URL` (default `site.config.js` `origins.test`) and refuses the production origin and
  production channel domains. It checks `/api/health`, `/api/channels`, the pages and `public/_headers` headers, the
  `/overlay.html` redirect, 426 on `/api/live` without Upgrade, `X-PixFray-Edge: hit` on repeat reads of
  `/api/picker`, `/api/catalog/:channel` and `/api/state/:channel` (a `?fresh=1` catalog read is a hit only within 1 s of the copy's read), the live socket's snapshot
  and ping/pong, then a fake chat duel and bot replies with the dev token on a channel whose chat isn't real
  (`--chat-channel`, else the first listed one whose public chat is local, or off and not pending). It removes the test
  bots after. Last, it restores `restoreTestChannel` to a minute earlier and compares its leaderboard and character list.
  Flags: `--channel`, `--chat-channel`, `--no-chat`, `--no-restore`, `--wait [seconds]`, `--expect-commit <sha>`. Pure helpers: `scripts/lib/staging-check.ts`, `scripts/lib/site-check.ts`.
- `test:staging:overlay` opens `/overlay.html?demo=1` headless (`launchChrome()`), blocks every Twitch request, and checks
  a transparent corner, painted fighters and a canvas that follows a resize.
- `test:prod` reads `MINI_BASE_URL` (default `site.config.js` `origins.production`) and makes GET requests only,
  through `readOnlyGet`, which refuses other methods, other origins and `/api/devtools`, `/api/admin`, `/api/dev`,
  `/api/state`, `/api/live` and `/auth/`. It expects `/api/health` to report HEAD's commit and `package.json`'s
  version unless told otherwise, and checks the pages and their headers, `/changelog/`'s `#current-version`, the
  built-in channels in `/api/channels`, edge hits on `/api/picker` and `/api/catalog/:defaultChannel`, and a static
  asset. Exit 0 pass, 1 fail. Pure helpers (`parseProdArgs`, `prodBaseUrl`, `workerFor`, `overrideHeader`,
  `commitMatches`, `versionMatches`, `healthProblems`, `changelogVersion`, `missingChannels`, `requestRefusal`,
  `readOnlyGet`): `scripts/lib/prod-check.ts`, covered by `tests/prod-check.test.ts`. docs/LIVE_FIX.md has the flags. The
  checks run side by side and print in order; `--wait` and the request pacing are in `scripts/lib/site-check.ts`, covered
  by `tests/site-check.test.ts`. The 180 s changelog wait (`--page-wait`) is in `tests/prod-check.ts`, covered by
  `tests/site-check-wait.test.ts` and `tests/prod-check-speed.test.ts`.

- `MINI_PORT` (default 5173) and `MINI_PERSIST` (a local state folder) are read by `vite.config.ts`, so
  `MINI_PORT=5199 MINI_PERSIST=.cloudflare/e2e-state bunx cf dev` runs beside another dev server.
- `tests/seed-local.ts` writes test-only sessions (owner 900001 nesszerra, alice_e2e, bob_e2e,
  carol_e2e) into that local AuthStore while no server holds it.
- Browser tests take `MINI_BASE_URL`; `tests/e2e-local.ts` sends signed EventSub webhooks to the
  real Worker (it needs `MINI_AUTH_SECRET`, which scripts/test-all.ts reads from `.dev.vars`
  without printing it) and drives the overlay, dashboard, admin and dev pages.
- `bun run test:twitch-loop` (`tests/twitch-loop.ts`) runs the test site's build against a stand-in for Twitch: sign-up,
  the bot joining, `!fray` as a signed webhook and the answer the bot posts, with Stream setup open. It never contacts
  Twitch, so it can't show that Twitch delivers a line or accepts an answer.
- The overlay draws the arena only with `arena=1` (the setup page's `/o/<channel>` link redirects to `/overlay?channel=<channel>&arena=1`, and older `/overlay` and `/overlay.html` links keep working unchanged).
- Worker unit tests share `tests/worker-fakes.ts`: the bound `SECRETS`, `namespace()` room fakes, `realRooms()`
  (real ChannelRooms on `node:sqlite`) and `roomCall()`, `memoryAuth()` and `sqliteAuth()` stores, `signIn()`,
  `req()` / `call()` for same-origin requests, and `twitchApi()` / `twitchSignIn()` for mocked Twitch calls.
- Served modules: `src/served/<name>.js` or `.ts` is served at `/<name>.js` as JavaScript, types stripped by
  oxc and comments kept (`scripts/lib/served.ts`, the `served-modules` steps in `vite.config.ts`); a name with
  both a `.js` and a `.ts` source fails. `bun run dev` serves them as `text/javascript` with `Cache-Control: no-cache`
  and no version. The build writes them to the output root and rewrites each `./<name>.ts` or `./<name>.js`
  between them, and in `public/*.html`, to `./<name>.js?v=<hash>`: the first 10 hex digits of a SHA-256 over
  each module's name and served code. The overlay compares the `?v=` it was loaded with against the one in
  `overlay.html` after a deploy and reloads itself between duels when they differ (`overlayVersionFromUrl` in `src/served/text.ts`).
  Pages bundled by Vite (`src/ui.ts`, `src/admin/characters.ts`) load `/hats.js`, `/pets.js`, `/cosmetics.js` and
  `/upload.js` by full URL at run time, without a version. URLs, `public/overlay.html` and `public/_headers`
  stay as they are; `src/dev.ts` is the owner page's bundled entry (`admin/dev/index.html`).
- Bindings (`cloudflare.config.ts`): ASSETS, ROOMS, AUTH, `BACKUPS` (D1 `<worker>-backups`, filled
  daily at 09:00 UTC by server/backups.ts; not under `cf dev`), `CF_VERSION_METADATA`, `PUBLIC_ORIGIN` (the EventSub callback and OAuth redirect origin), the secrets
  `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `AUTH_SECRET` and `INTERNAL_SECRET`, `CHAT_BOT` and `BOT_LOGIN`, `SENTRY_CONFIG` (an optional Worker secret: sentry mode's channels and limits as JSON), `ERROR_REPORT_DSN` (an optional Worker secret: the Sentry DSN for server errors), `LOOT_CHANNELS` (the loot-drop list as JSON: `["*"]` for every channel, or logins; set only when non-empty), `BOSS_CHANNELS` (the chat-boss list in the same JSON shape, from `site.config.js` `boss`: production `["nesszerra"]`, test `["*"]`; set only when non-empty), `SENTRY_DISCORD_WEBHOOK` (a Worker secret: the owner's Discord webhook for sentry pings; unset means no pings), `FEEDBACK_DISCORD_WEBHOOK` (a Worker secret: the owner's Discord webhook for `!feedback`; unset, the sentry webhook gets it)
  (from `site.config.js` `bot`), and on the test site only `BOT_DEBUG` and the secret `DEV_TOOLS_TOKEN`.
  `OWNER_TWITCH_ID` (the owner's Twitch id) and `CHANNEL_ORIGINS` (JSON text from `channelDomains`; anything but a
  JSON object of URLs means no channel domains) are left out under `MINI_LOCAL_TEST=1`. `GITHUB_TOKEN`,
  `GITHUB_REPO`, `CF_API_TOKEN` and `CF_ACCOUNT_ID` are optional secrets set outside the config
  (docs/LIVE_FIX.md); declared secrets would be required at deploy time. `TURNSTILE_SECRET` is optional the same way;
  `TURNSTILE_SITE_KEY` comes from `site.config.js` `turnstile` (left out under `MINI_LOCAL_TEST=1`). Not under `cf dev`
  or `MINI_LOCAL_TEST=1`: `BACKUP_FLOW` (Workflow `<worker>-backups`, class `BackupWorkflow`), `WRITE_LIMIT` (rate
  limiter, namespace `7301` production, `7302` test, 30 per 60 s), `REGISTRY`, `ANALYTICS`, `AI`.
