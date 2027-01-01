---
bump: minor
page: Chat boss
---
Chat boss fights: a mod or the broadcaster types `!boss` while live and everyone in chat types `!hit` to beat a giant together before time runs out.

- `server/boss.ts`, `server/room-boss.ts`: the six catalog bosses, fixed health from the last fight's distinct hitters, 5 hits per viewer 4 seconds apart for 10 to 30 damage, atomic win/time-out payout, the boss-only "Boss Slayer" title, silent cancels and loot drop exclusion; a `!hit` that cannot count is plain chat and uses no command limits.
- `site.config.js`, `cloudflare.config.ts`, `server/channel.ts`, `server/worker.ts`: `boss` channels flow to the Worker as `BOSS_CHANNELS` (production: the owner's channel, test: every channel).
- `src/served/overlay-boss.ts`, `src/served/overlay-boss-entrance.ts`, `src/served/overlay-boss-paint.ts`, `src/served/overlay-demo.ts`: the boss drops in from above behind the fighters with ground beats, a growing shadow, one slam, a roar, its name big for a moment and then its name, health bar, `!hit` and time, throws tomatoes from each hitter, and plays the win or time-out ending; `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` (any of the six bosses; unknown plays Frost Dragon) plays a full local fight. `fx=off` removes the boss ground grit, the slam jolt, dust, floor chunks and knock-back while the drop, roar, big name and sign still play.
- `src/admin/rules.ts`, `src/dashboard/shop.ts`, `src/dashboard/state.ts`: the Chat boss settings group on the Rules tab and the "Boss Slayer" title tile in the shop.
- `scripts/lib/test-box.ts`: each box test job starts without the old test server state, so repeated runs on one day no longer hit the daily rank-reset limit.

<!-- page -->
- New: `!boss` (broadcaster or mod, live only) brings a giant to the stream, and everyone types `!hit` to beat it together for PixFray dollars.
- New: The top hitter on a beaten boss wins the "Boss Slayer" title.
- New: `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` previews a full chat boss fight.
