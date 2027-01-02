# How duels work

Everything a viewer or mod needs to know about a duel, from the challenge to the payout.

## Starting a duel

- `!fight @viewer` challenges someone. They answer `!accept` or `!decline`.
- `!rematch` challenges the last viewer you fought.
- On a channel with the PixFray chat bot, `!fight @<bot login>` fights the PixFray bot at once. There is no accept
  step. `!challenge` and `!duel` also work, and so does `!rematch` after a bot fight. See
  [Ranked and unrated duels](#ranked-and-unrated-duels).
- `!fray` links to the channel's fighter page: an invitation to make a fighter, or a short link to yours if you have one.

The channel starts at most 500 duels a UTC day. At the limit, `!fight`, a bot fight and `!rematch` start nothing and the bot says the duels are done for today (once per 10 minutes); a challenge already open can still be accepted, and `!rematch` accepts one the same way `!accept` does. A fight already in line ends quietly. The count resets at 00:00 UTC.

If a quick fight can't start yet (one of you is in a fight, a result is still playing, a fighter is knocked out or every ring is taken), the challenge waits in line for 2 minutes and goes out by itself. If it can't go out in time, the bot tells the challenger to try again. When it does go out, the bot calls the opponent, who has the usual time to `!accept` or `!decline`. Each viewer can have 2 fights waiting as challenger and 2 as opponent, and a channel 10. `!decline` leaves the line. A pair under the rematch wait and fights with the PixFray bot are not queued.

## How a duel is rolled

The duel is rolled at once, the moment the challenge is accepted.

- Fighters take turns, challenger first. Both start at 100 HP.
- Each swing is a d6:

  | Roll | Result |
  |---|---|
  | 6 | Crit for 50 |
  | 5 | Hit for 34 |
  | 3-4 | Miss |
  | 1-2 | The defender counters for 34 |

- Each blow lands up to 20% lighter or heavier, at random: a hit does 27 to 41, a crit 40 to 60.
  Power and guard then scale it.
- After 12 rolls, the fighter with more HP wins. Equal HP goes to sudden death.
- A ranked winner gains exactly the Elo the loser loses (the channel's Elo K-factor sets the size). The numbers
  don't depend on who typed `!fight`.
- A winner who took no damage gets +3 Elo on top.

## What chat sees

- The bot only says "Fight on: A (1012) vs B (988)! Watch the stream for the winner." (Elo from before the fight).
- With **Compact bot replies** on (`botCompact`), the fight line is `Fight on: A vs B!` (no Elo and no hint of a winner), and the result is one line, such as `A beat B! +12 Elo, +$5`. Off gives the lines above.
- The overlay replays the duel in about 8-25 s, then shows the Elo change.
- When a chat boss lands near a duel, both fighters are tossed, shake and say "OOF!". It is for show: the duel was already
  rolled, so health, Elo and the winner don't change.
- On a channel with the PixFray chat bot, the bot then announces the winner in chat.
- `!ranks` and the website hold back the new numbers until the replay has played (plus the
  channel's stream delay), so chat doesn't spoil the stream.

## Upgrades, hats and check-ins

- Each win earns an upgrade point and unlocks hats, and every 3rd ranked loss earns a point too. Points have no cap. Points buy levels in seven stats:

  | Stat | Each level (levels 1-8) | Ceiling |
  |---|---|---|
  | Power | +4% damage dealt | 60% |
  | Guard | -4% damage taken | 60% |
  | Luck | 4% of your misses still hit | 50% |
  | Crit | 4% of your hits become crits (HP fights: a strike or heavy deals +50%) | 50% |
  | Dodge | 4% of hits and crits on you miss | 50% |
  | Counter | +2% counter damage, and 2% of a foe's misses become your counter | 60% damage, 50% chance |
  | Vitality | +4 max HP | +60 HP |

- Luck, dodge and counter work in quick duels only. Vitality works in both: you start with more HP, heal up to it, and a flawless win needs all of it. A swing checks luck, then crit, then dodge, then
  counter, so a dodged hit can still turn into your counter.
- There are 41 hats. Cap, Bandana, Party and Sprout are free from the start, and the Crown is the last unlock, at 20 wins.
- Levels 1-8 of a stat cost 1 point each; the cost doubles every 8 levels after that, and each level
  adds less as the stat nears its ceiling. Mods set the highest level that counts on their channel
  (16 by default); levels above it stay saved.
- Level sync: when one fighter's levels (pet boost included) cost more than 10 points above the
  other's, the stronger fighter plays that duel with levels taken off their highest stat until the gap
  is 10. It applies to every duel, ranked or not, quick or HP, and never changes a saved build. A
  fresh fighter against a top build wins about 2 in 5 instead of about 1 in 40.
- Comeback sync (hidden from players): a fighter on a run of rated losses gets a tighter margin, so
  their opponent is trimmed closer: 2 losses in a row 6 points, 3 losses 4, 4 or more 0. A rated win,
  a rank reset or a rank restore ends the run (on stage or off; the saved
  row clears too); unrated duels don't change it. The run is
  `lossStreak` on the player and `loss_streak` on the profile row, and overlays never receive it.
  Measured with the duel reducer and the 0.15.0 blow spread (5,000 duels per side): the strongest
  10-point build (guard 9) wins 69% against a fresh fighter at margin 10, 63% at 6, 58% at 4 and 50%
  at 0 (73%, 64%, 59% and 50% before the spread). A guard-heavy fighter on a run can win about 56% of
  the next duel against a stronger build trimmed to 0 (58% before the spread).
- `!daily`, once per live stream (not per calendar day), adds a point too, with streak bonuses: +1 at 3, 7, 14 and 30
  streams, +2 at 60, +3 at 100, +5 at 200 and +10 at 365. `!checkin` still runs it once and prefixes
  the normal reply with "!checkin is now !daily."; using both words never gives a second reward.
  An existing saved custom `!checkin` command still wins; mods can't save a new one with that name.
- `!new` names the newest PixFray release and links to the changelog page. `!changelog` still runs it
  once with "!changelog is now !new." in front; an existing saved custom `!changelog` command wins, and
  mods can't save a new one with that name.
- `!top` still runs `!ranks` once with "Use !ranks instead of !top." in front; an existing saved custom
  `!top` command wins, and mods can't save a new one with that name.
- `!pet`, `!stats`, `!look` and `!elo` are retired. They answer one notice line instead of their old
  output, with or without `@name`: `!elo` points to `!ranks`, and the other three point to your fighter
  page (where pets, upgrades and looks live). An existing saved custom command with one of those names
  still wins, and those names stay free for new custom commands.
- A legendary pet gives +1 to 4 different stats, rolled at random when you buy it. You can reroll them
  once for free on the Fighter tab; the new set is always different. Not during a challenge or duel.
- The shop has 28 built-in pets, from Common to Legendary, plus any the channel's mods upload.
- A fighter can bring up to 3 pets at once: a lead pet and up to two more, in order. Every brought pet's stat
  boost adds up, on top of the level the channel allows (3 rare pets of one stat give up to 6 on that stat).
  Level sync counts the sum. A change of pets that changes the boost is refused during a challenge or duel, as before.
- Viewers choose where each brought pet stands around their fighter, from the named spots `behind`, `front`,
  `shoulder`, `head`, `above` and `far`. With no choice the defaults are `behind` for one pet, `behind,front`
  for two and `behind,front,shoulder` for three. Choosing spots is free for everyone with a pet, also with one
  pet, and changing only the spots is allowed during a challenge or duel because it changes no stats or boost.
- A fighter starts with 1 pet slot. The 2nd and 3rd slots are bought on the fighter page with duel dollars
  (2nd for 100 by default, 3rd for 250; the mod page sets both prices). Once bought, a slot stays. Pet slots
  are never paid with style dollars, and they are not loot prizes.

## PixFray dollars

- Ranked duels pay saved fighters: $5 a win, $3 a loss. Past a pair limit (if mods set one, below), a
  duel pays half ($2 and $1). Other unrated duels pay nothing.
- `!wallet` shows your dollars, and your style dollars if you have any.
- `!give @name 10` passes them on, and `!give @name all` passes on every dollar (`!pay` is a hidden alias of
  `!give`). You can give any amount after 5 finished duels, only while the stream is live.
- On a channel that has PixFray channel point rewards, redeeming one adds **style dollars** to your saved fighter
  and the bot says your style balance. Without a saved fighter the redemption is refunded and the bot links the
  fighter page. The broadcaster sets these rewards up on the mod page (docs/STREAMER_SETUP.md).
- Style dollars buy looks, hats and build slots, and they're spent before your duel dollars. They never buy pets
  or pet slots (pets are the only thing in the shop that adds stats), and `!give` / `!pay` can't move them, so channel points
  don't buy duel strength.
- Dollars and style dollars show only to you, mods and the owner on the website.

## The chat boss

- On channels that run chat bosses (production: `nesszerra` and `miolafff`; test: every channel), the broadcaster or a mod
  can type `!boss` while the stream is live to bring one of 18 giants on stream: Golem, Frost Dragon, Ancient
  Treant, Shuten Oni, Eight Head Serpent, Bronze Giant, Lava Colossus, Thunder Titan, Void Devourer, Seraph, Skeleton
  Lord, Stone Golem, Gashadokuro, Fallen Immortal, Jiaolong, Nine Tail Spirit, Jade Golem or Jade Treant. Viewers can
  also pick the first six as fighters; the other 12 only ever appear as bosses. The same boss never comes twice in a row. There is one boss
  at a time and at most 5 a UTC day. A boss never opens while a loot drop is open or still owes its summary, and a
  loot drop never opens during a boss; an automatic drop that falls due then comes shortly after the boss ends. Each
  refusal gets one plain line.
- A boss also comes by itself while the stream is live: a random 45 to 60 minutes after the stream is noticed, and again
  after each boss, `!boss` ones included. At least 3 people must be watching (Twitch's viewer count); with fewer it looks
  again every 5 minutes. It waits for an open loot drop to finish and shares the 5-a-day limit with `!boss`. The
  **Bosses come by themselves** switch on the Rules tab (`bossAuto`, on by default) turns this off; `!boss` still works.
  No boss comes while duels are paused.
- Everyone can type `!hit`, even without a saved fighter. One `!hit` joins the fight and lands the first attack; from then
  on the fighter attacks by itself every 4 seconds until the boss falls or leaves. An attack does a random whole number
  from 10 to 30. Hats, levels and pets change nothing, so a newcomer counts as much as a regular. A `!hit` that can't
  count (no boss open, or already in the fight) is treated as plain chat and uses none of the command limits. The bot
  never replies to `!hit`.
- The boss hits back every second round (about every 8 seconds), and every round once it is under 30% health. A strike
  knocks out a quarter of everyone fighting, rounded down and at least 1, picked at random from those standing. A
  knocked-out fighter misses its next attack, then gets up and fights on by itself. It loses no dollars and is paid as
  usual. A fighter in a duel can be struck too: the duel plays on unchanged, but it still misses its next boss attack.
- The boss's health is set when it opens: 220 for each viewer who fought the channel's last boss, counting at least 2
  and at most 100 viewers (2 when there was no last boss), for a 90 second fight. A longer or shorter `bossSec` scales it.
  So it runs from 440 to 22,000 at 90 seconds and grows and shrinks with the chat.
- Win: when its health reaches 0 the boss is down at once. Each hitter with a saved fighter gets `bossWinDollars`
  (10 PixFray dollars by default). The top hitter (most damage; a tie goes to whoever reached it first) gets the
  "Boss Slayer" title, kept forever and never sold or given by a loot drop. A Twitch account under 7 days old can hit
  but is paid nothing and can't take the title, which goes to the next eligible hitter; hitters without a saved fighter
  are paid nothing either. Payouts hold at the dollars cap.
- Time out: when `bossSec` (90 seconds by default, 30 to 300) runs out, the boss leaves and each hitter with a saved
  fighter gets `bossLossDollars` (3 PixFray dollars by default). Nobody hitting means no payout and the line says it
  left bored.
- The bot posts one line when the boss opens (who came, type `!hit`, the seconds) and one when it ends: the boss's
  name, win or not, how many fought, the top hitter and the pay. If any hitter had no saved fighter the line ends
  with one invite and the fighter page link. With **Compact bot replies** on, both lines are shorter.
- Going offline, the bot being turned off, a rank reset or PixFray being turned off during a fight closes the boss
  silently and pays nothing.
- The overlay shows the boss on the right behind the fighters, with its name, health bar, `!hit` and the time left.
  While it shows, a `!hit` line gives no speech bubble and no hop.

## The weekly crown

- A ranked win is 3 crown points and a ranked loss is 1. Unrated duels and bot fights score nothing.
- Only the first 3 fights a day (UTC) between the same two people count. A later one says "No crown points: only a
  pair's first 3 fights a day count."
- The race starts over every Monday at 00:00 UTC. Only crown points go back to 0: Elo, dollars, pets and items stay. A
  rank reset leaves the race alone.
- Last week's winner wears a glowing crown on their head, in place of a hat, and a WEEKLY CHAMPION tag on the overlay for
  the whole week, even when someone else leads the new race. A tie goes to more wins, then to who got there first. After a week with no
  counted fights nobody wears it.
- The Ranks tab shows the race: the top 10, and your own row below it when you're further down.
- In chat the winner's result line adds "+3 crown points, now 3rd, 4 behind Pixel.", and `!daily` adds your place and
  who to fight next. Once a week, right after a ranked result, the bot names last week's winner.
- Mods can take someone out of the race on the mod page (**Players** tab, "Take a fighter out of the weekly crown
  race") and put them back there. They keep their fighter, rank, dollars and items. Their fights score no crown points
  for either side, and if they wear the crown it goes to last week's runner-up. A Twitch ban or timeout doesn't do this
  by itself.

## Ranked and unrated duels

- Duels count only while the stream is live. Offline duels are unrated and pay nothing. If Twitch
  can't say whether the stream is live, the last answer stands.
- Live duels are always ranked, with no limit per pair. Mods can set a limit per pair each stream in
  the balance editor (0 means no limit). With one, the last ranked result says "Last ranked duel
  between them this stream." After that the pair still fights, unrated, for half the dollars, and
  they're ranked again next stream.
- A Twitch account under 7 days old also duels unrated. If Twitch can't say how old an account is,
  the duel is ranked.
- An unrated duel moves no Elo, wins or losses. The reply starts "Just for fun" and says why.
- Bot fights are always unrated. They move no Elo, wins, losses or dollars, and check-in and upgrade points don't
  change. The reply starts "Just for fun (PixFray bot)".
- A viewer can use 20 chat commands a minute and 300 an hour in one channel, and a channel 5,000 a day (UTC), with a
  few more kept for the broadcaster and mods. Past that the bot stays quiet.
- Each viewer waits at least 30 s between bot fights (longer if the channel's rematch delay is set higher), and
  the reply gives the time left. A new bot fight also waits while the bot's last fight still plays on stream.
- The bot is never knocked out and has no saved profile, so it never shows in `!ranks` or on the leaderboard. Level
  sync still applies: a viewer more than 10 points ahead plays with the extra levels taken off.

## Feedback

`!feedback <your idea>` in chat sends feedback or a feature request to the PixFray site owner (`!suggest` works too). It needs no fighter and works live or offline while the bot is on. The message is saved with your Twitch login and sent to the PixFray owner. One a minute and five a day (UTC) per viewer in each channel; up to 400 characters.

## What mods and the broadcaster control

- Mods tune every number in the balance editor on the mod controls page. Every change is versioned
  and can be undone.
- A duel keeps the rules it started with. A change to "Idle duel cancelled after" (or HP, cooldowns, respawn and
  rematch wait) applies from the next duel; a fight already on stage keeps its own countdown on the mod page.
- Mods reset one pair's ranked duels for this stream with `!resetpair @name @name` in chat or
  "Reset pair count" on the mod page.
- Mods review viewer sprites with `!charac` (who is waiting) and `!charac approve|reject|remove @name`
  in chat (PixFray bot channels only), or on the mod page's Characters tab. `!charac approve @name New name`
  renames the sprite as it goes live. Chat approves only a picture a mod has opened on the Characters tab; if the
  viewer sends a new one, open that one too. A sprite with a walk can only be approved on the mod page's Characters
  tab, where its four frames are shown; `!charac approve` from chat points there.
- Only the broadcaster (or the site owner) can reset all ranks, turn
  PixFray off or move chat from another site.
- Turning PixFray off keeps every fighter and rank.

The exact rules and data formats are in [CONTRACTS.md](CONTRACTS.md).
