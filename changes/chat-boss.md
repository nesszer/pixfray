---
bump: minor
page: Chat boss
---
Chat boss fights: a mod or the broadcaster types `!boss` while live and everyone in chat types `!hit` to beat a giant together before time runs out.

- `server/boss.ts`, `server/room-boss.ts`: the six catalog bosses, fixed health from the last fight's distinct hitters, 5 hits per viewer 4 seconds apart for 10 to 30 damage, atomic win/time-out payout, the boss-only "Boss Slayer" title, silent cancels and loot drop exclusion; a `!hit` that cannot count is plain chat and uses no command limits.
- `site.config.js`, `cloudflare.config.ts`, `server/channel.ts`, `server/worker.ts`: `boss` channels flow to the Worker as `BOSS_CHANNELS` (production: the owner's channel, test: every channel).
- `src/served/overlay-boss.ts`, `src/served/overlay-boss-entrance.ts`, `src/served/overlay-boss-entrances.ts`, `src/served/overlay-boss-entrances-extra.ts`, `src/served/overlay-boss-particles.ts`, `src/served/overlay-boss-props.ts`, `src/served/overlay-boss-props-extra.ts`, `src/served/overlay-boss-name.ts`, `src/served/overlay-boss-sounds.ts`, `src/served/overlay-boss-paint.ts`, `src/served/overlay-demo.ts`: each of the six bosses plays its own entrance behind the fighters, built from who it is, then its name big for a moment and its name, health bar, `!hit` and time, throws tomatoes from each hitter, and plays the win or time-out ending; `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` (any of the six bosses; unknown plays Frost Dragon) plays a full local fight. `fx=off` removes the boss entrance particles, light, water, frost and recolor, boss jolts and boss knock-back while each boss still arrives in its own way, roars and gets its sign.
- `src/admin/rules.ts`, `src/dashboard/shop.ts`, `src/dashboard/state.ts`: the Chat boss settings group on the Rules tab and the "Boss Slayer" title tile in the shop.
- `scripts/lib/test-box.ts`: each box test job starts without the old test server state, so repeated runs on one day no longer hit the daily rank-reset limit.

<!-- page -->
- New: `!boss` (broadcaster or mod, live only) brings a giant to the stream, and everyone types `!hit` to beat it together for PixFray dollars.
- New: The top hitter on a beaten boss wins the "Boss Slayer" title.
- New: Each of the six bosses arrives in its own way, from a golem built out of falling boulders to a serpent that bursts up from below.
- New: `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` previews a full chat boss fight.
- Fixed: Fighter names stay visible when fighters stand close together, and hit text no longer covers health numbers.
