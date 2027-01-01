# Streamer setup

This guide is for a streamer adding PixFray to their Twitch channel (Kick channels work too; see [Kick channels](#kick-channels)). After you sign in (step 1),
steps 2 to 5 below match the four steps of **Stream setup** on the mod controls page
(`/admin/?channel=<you>#chat/steps`), in the same order and under the same titles. pixfray.xyz answers
chat with its own bot account, `pixfray`. Each step holds its own buttons and turns Done by itself
once it works. Setup takes about 10 minutes.

## How the mod controls page is laid out

The page has five tabs: **Control room**, **Players**, **Rules**, **Characters** and **Stream setup**. The last
four are split into sections behind a small switcher, so you pick the thing to configure and see only that: a rail
beside the section on a wide screen, one scrolling row of chips above it on a phone. The address names both, and a
reload keeps the section open (docs/PAGES.md, "Mod page sections").

- Players (`#players`): **Ranks** `#players/ranks`, **Gift dollars** `#players/gift`, **Pair limit**
  `#players/pair`, **Crown race** `#players/crown`.
- Rules (`#rules`): **Duels** `#rules/duels`, **Ranking** `#rules/ranking`, **Check-ins** `#rules/checkins`,
  **Dollars** `#rules/dollars`, **Shop** `#rules/shop`, **History** `#rules/history`. The five editable sections
  are one form: edits made in several of them are kept while you switch, one **Save** writes them as a single
  version with one note, and **Discard** drops them all. A section you changed, or one holding a value that is
  wrong, is marked in the switcher in words, and the message names a wrong field in a section you closed and leads
  you there. **History** lists past versions open, each with **Revert**.
- Characters (`#characters`): **Viewer sprites** `#characters/review`, **Custom characters**
  `#characters/custom`, **Custom pets** `#characters/pets`.
- Stream setup (`#chat`): **Setup steps** `#chat/steps`, **Chat connection** `#chat/chat`, **Chat commands**
  `#chat/commands`, **Channel points** `#chat/rewards`, **Help & power** `#chat/help`. The sample stream and the
  test chat stay beside the steps and rest while another section is open. **Help & power** holds the sections
  "If something doesn't work", "Test !daily while offline" and "Turn PixFray off".

**Control room** is one desk and keeps its own address, `#live`. A link to a tab alone still opens it, at its first
section. A section that doesn't apply to your channel, or that a moderator may not use, isn't in the switcher at all:
**Chat commands** only once the bot is in your chat, **Channel points** only where Twitch offers channel points,
**Chat connection** only where there is a bot to connect, and "Turn PixFray off" only for the broadcaster or the site
owner. The marks the switcher shows are the same state the page already shows.

When the channel's own broadcaster has not agreed to the current terms, one calm notice sits above the tabs: it links the Terms and Privacy page and has an **I agree** button. It hides once saved and blocks nothing, so chat, duels, the overlay and all controls keep working. Only the broadcaster sees it, not moderators or the site owner on someone else's channel. If saving fails, the notice stays open, says why, and **I agree** can be tried again.

## 1. Sign in on /start

Open `https://pixfray.xyz/start/`: it redirects to the home page at `/` for sign-in. Type your channel and press **Start the fight** to see an example first, if you like;
that part needs no sign-in and changes nothing. Then click **Sign in with Twitch**, as the Twitch account you
stream on. After Twitch returns you to `/start/`, the dedicated full-screen onboarding screen asks which channel to set up. Nothing turns on and the bot stays out
of every chat until you agree. If you have not agreed to the current terms, the question is a short chat with the
PixFray bot over the arena: it checks the channel name, makes three points (the bot joins chat and only keeps what
people send with `!feedback`, you stay in charge and can pause duels or turn PixFray off, and keep it clean under
Twitch's rules), and each answer lights one of three torches. When all three burn, on a mouse or touch screen hold
the wax seal for about 0.7 seconds to stamp it; with a keyboard or screen reader one press stamps it. The Terms and
Privacy page links are shown beside the seal, and nothing counts as agreed before the seal. A reload starts the chat again. If you already agreed to the current terms, the short question
(**Open Stream setup for \<your name\>?** or **Set up PixFray on \<your name\>?**) opens with **Yes, set it up** as
before. PixFray turns on for that channel only; nobody can turn it on for someone else's. The question waits 10
minutes; after that, sign in again. If agreeing fails, the seal opens again and you can retry with the torches still lit.

- Some sites show Cloudflare's "not a bot" check above the button. Finish it first; if sign-in sends you back with
  "The check that you're not a bot didn't pass or ran out of time", finish it again and sign in.

- Up to 200 channels can be on. If PixFray is full, /start says so; try again in a few days.
- PixFray turns on at once if your Twitch account is at least 30 days old and you are Affiliate or
  Partner or have a saved past broadcast. Otherwise, or if Twitch can't be asked about past
  broadcasts, the sign-up waits for the site owner's approval; sign in on /start later to check.
- Twitch asks to let PixFray read your moderator list (`moderation:read`), so your mods can open
  your mod controls too, and to let the PixFray bot into your chat (`channel:bot`). The bot posts
  as its own account. PixFray never posts in chat as you and never changes your channel.
- If you cancel those permissions, /start offers **Set up without these permissions**. Only you
  can then open your mod controls, and the bot stays out of your chat, until you click **Add the
  PixFray bot** and **Connect mod access** in the checklist.
- If the question names the wrong account, press **Use another account** (it stays available until the seal sends the yes). Nothing is set up on it. Twitch signs in
  whichever account your browser has open there, so log out on twitch.tv, log in to your streaming account, then come
  back and sign in.
- If you notice only later, Stream setup says **Setting up \<name\>. Not the account you stream on?** until the overlay
  is in OBS. **Switch account** opens the same steps. Turn the wrong channel off with **Turn PixFray off** on its
  mod controls page first.

On your channel's viewer page, signed-out viewers see one small line by **Sign in to save**: "By signing in you agree to the Terms." with the Terms link; it hides once they sign in.

After sign-in you land on the Stream setup tab of your mod controls, open at its **Setup steps** section
(`/admin/?channel=<you>#chat/steps`). Later, opening `/admin/` while
signed in takes you straight to your channel, and signing in or out keeps you on the same page.

### Try a duel before you go live

Beside the checklist (below it on a narrow screen), inside **Setup steps**, is a **Sample stream**: the overlay
with made-up fighters. Under it
is a **Test chat** with `!fight @Mochi` already typed. Press **Send** and Bean and Mochi fight one duel in the sample
stream, the way your viewers will see it. You can do this before the bot or OBS is connected.

- Nothing is saved, nothing is posted in your Twitch chat and nothing shows on your stream.
- If Send says the picture hasn't loaded yet, scroll to the sample stream and send again.
- Changing a quick pick on Stream setup (**Bot posts by itself**, **Bot replies**) says in the test chat what it
  changed. Changing **Fighter size** on the **Control room** tab reloads the sample stream at the new size.
- With reduced motion turned on in your system settings, the test chat gives the result without playing the duel.

## 2. Add the PixFray bot to your chat

If you allowed the bot when you signed up, or when you click **Add the PixFray bot** and approve on
Twitch, PixFray joins your chat as soon as you sign in, and this step is Done with the note **It joined when
you signed in.** If that join fails, the page comes back at the **Chat connection** section (`#chat/chat`) with
**Connect chat** highlighted and a status line
saying the bot is allowed. Press **Connect chat** to connect it. Nothing connects until you press it, and this
step turns Done once chat is connected.

- Type `/mod pixfray` in your chat. Twitch lets a bot that isn't a moderator answer only about one
  command a second.
- The bot answers 11 commands: `!fight`, `!accept`, `!decline`,
  `!rematch`, `!daily`, `!wallet`, `!give` (`!pay` also works), `!ranks`, `!fray`, `!new` and `!feedback`. The
  **Chat commands** section (`#chat/commands`) adds your own text commands; it shows once the bot is in your chat.
  `!checkin` still runs
  `!daily` once with "!checkin is now !daily." before the normal reply, `!changelog` runs `!new`
  with "!changelog is now !new.", and `!top` runs `!ranks` with "Use !ranks instead of !top.";
  rewards still count once per live stream, not per calendar day. Existing custom replies for those
  words keep working, but mods can't save new commands with those names. `!pet`, `!stats`, `!look`
  and `!elo` are retired: they answer one notice line pointing to the fighter page (or `!ranks` for
  `!elo`), show no old output, and an existing custom command with one of those names still wins.
- Loot drops run on every channel with the bot. New channels start with a drop every 15 minutes and the `!fray` reminder every 30 minutes; a channel that already has settings keeps them. A broadcaster's or mod's `!drop` opens an extra one right away while the stream is live, however recent the last drop was, and doesn't move the automatic ones. Change the drops on the Rules tab's **Dollars** section (`#rules/dollars`) under Loot drops and the reminder under **Duels** (`#rules/duels`) in its Chat bot group, or both with the setup step's **Bot posts by itself** pick.

Viewers' `!feedback <text>` messages are saved with their Twitch login and sent to the PixFray owner.

A moderator, or the site owner looking at your channel, sees **Connect chat** on this step instead. It works
once you allowed the bot or made it a moderator.

## 3. Add the overlay to OBS

Under "Add the overlay to OBS", drag the **PixFray overlay** tile onto the OBS preview and click Yes when OBS
asks. OBS adds a Browser Source named PixFray overlay at 1920 × 1080. The link in the tile carries `layer-name`, `layer-width` and `layer-height`, which OBS
reads and takes off the URL.

To add it by hand, or from a phone or tablet (no tile there), click **Copy link**. In OBS add a Browser Source, paste
the link and set 1920 × 1080 at 30 FPS. Turn off "Shutdown source when not visible".
**Copy link** gives the short `/o/<channel>` address, and existing `/overlay` and `/overlay.html` links keep working
unchanged.

The step **Add the overlay to OBS** turns to Done within 10 seconds of the source loading.

While the step is open and no overlay is connected, it says **Waiting for OBS**. When OBS connects, the step
says **It's working, look at OBS** if the source has just loaded, or **OBS is connected.** otherwise, and the
tile hides for 20 seconds before the step folds to one line. Once the overlay is connected, a short welcome
fight plays on the stream, once per channel on its first overlay, with two made-up fighters named Pix and Fray. A channel that already has fighters skips it. It is never sent
to viewers and ends as soon as a real fight or chatter starts.

If two overlays connect at once, the step shows **Check** and says how many are connected. Two is usually a
PixFray source added twice: delete the extra one under Sources in OBS. If you stream from two PCs, two is fine.
Three or more means PixFray was added more than once.

The overlay's look has one home: the **Control room** tab, the first tab of the mod controls
(`/admin/?channel=<you>#live`). On its left is your stream: the overlay page loaded inside the mod page, muted, so it
makes no sound there and is not counted as an overlay in OBS. It is open only while you have that tab in front of you.
Under the picture are the moderation buttons: **Pause duels**, **Reset everyone's health** and **Cancel open duels and
restart rounds**. On the right is one **Overlay** box, so you change the look while you watch it, and it holds
**Copy link** too. An empty arena says fighters appear when viewers chat. Under the picture a line says whether OBS has
the overlay open now: **OBS connected**, **Not open in OBS** with the link to this step, or how many are open.

Every control in the **Overlay** box saves the moment you change it, and says saving, saved or failed under its row, so
the link stays short instead of carrying options. A change another mod makes shows up in the box on its own.

- **Show overlay on stream** is the master switch: turn it off and the whole overlay goes quiet on stream within seconds
  (fighters, nameplates, bubbles, duels, duel bars, banners, announcements, loot chests and coins, effects, the
  welcome fight and the status text, with no sound and a transparent background) while duels, chat commands, loot and
  ranks keep working. While it is off the picture says **Hidden on stream** and a notice above the tabs on the mod page
  says the overlay is hidden on stream, with a **Show overlay** button to turn it back on. Turning it back on shows the
  present moment: fighters who are active now and any duel still running, with no replay of what happened while it was
  hidden.
- **Fighter size** sets how big the characters are on the overlay: Small (48 px), Medium (60 px, the default) or
  Large (96 px). Saved for the channel, so open overlays change within seconds. An older link with `size=` keeps that
  size until you copy the link again.
- **Chat bubbles** shows each chat message and win taunt above the chatter's fighter.
- **Hit effects** draws the glow, sparks, shake and knockout push-in on a landed blow.
- **Duel sounds** plays the short synthesized blips (off until you or the link turns it on).
- **Banner** picks where the duel announcement shows: **Off** (the default), **Top** or **Bottom**.

A closed **More** at the bottom of the box holds the rest: an **Exact fighter size** slider (24 to 96 px), **Most
characters on stream** (15 to 100; when it is full, the chatter who has been quiet longest leaves), **Open live
overlay** (your overlay in its own tab) and **Open demo duel** (a preview with made-up chatters).

Flip a control and open overlays change within seconds, with no new link (a hand-made link without `arena=1` doesn't
follow them). You and your moderators change the same controls on the **Control room** tab; what each of you is allowed
to save is unchanged.

A link that already names one of these wins over the switch, because the page can't see the links you pasted: an
older link with `bubbles=0`, `fx=off` or `show=0` keeps that feature hidden whatever the switch says, and one
with `sound=1` keeps playing sounds after you turn **Duel sounds** off. Copy the link again to drop the old one.

The step has two quick picks of its own, each one saved on its own:

- **Bot posts by itself** sets the loot drops and the `!fray` reminder: loot every 15 minutes with the reminder every 30 (**lively**, the default for new channels), or loot every 30 minutes with no reminder (**chill**).
- **Bot replies** picks the full chat lines (the default) or compact ones: short lines with just the result.

To change them later: on the Rules tab's **Duels** section (`#rules/duels`) the reminder and compact replies are
under **Chat bot**, and on its **Dollars** section (`#rules/dollars`) the loot timing is under **Loot drops**.
**Show loot drops on the overlay** is with them, since it belongs to loot. Everything else about the overlay's look is on
the **Control room** tab, not on the Rules tab or in the setup steps.

A chatter who hasn't chosen a character walks on as a random one that nobody on stage is wearing and that isn't
a recolour of one on stage (the pick repeats only when every character family is taken). Characters viewers
chose on the fighter page or with `!avatar` are never changed.

## 4. Type !fray in your chat

Click **Open my chat**, type `!fray` and send it (**Copy !fray** copies it). The step says **Waiting for !fray** until
the bot answers in your chat, then **The bot answered. Viewers can play now.** and turns Done. If the bot heard you
but Twitch dropped its answer, the step says why. If the bot is turned off, the step stays To do: type `!fray on` first.

## 5. Let your moderators help (optional)

**Let your moderators help** is Done when the moderator-list permission is stored. If you skipped
it, click **Connect mod access** and approve the permission while signed in to Twitch as yourself. This step
is never folded: it always shows its text and button, so your moderators' status stays in view.

Moderators can edit chat commands, use Clear arena, change the balance and review viewer sprites.
The Rules tab's **Check-ins** section (`#rules/checkins`) has the Check-ins group's **Highest stat level that
counts** (16 by default): fighters' upgrade levels above it
stay saved but don't count in your channel's duels.
Viewers spend their points on six stats (power, guard, luck, crit, dodge and counter) on their
fighter page; docs/DUELS.md lists what each one does.
Only you (or the site owner) can click **Reset all ranks** on the Players tab's **Ranks** section
(`#players/ranks`), **Turn PixFray off** on Stream setup's **Help & power** section (`#chat/help`) or move chat from
another site. **Reset all ranks** works up to 5 times a day (UTC). A moderator who can't use a section doesn't see it.

The step reads differently depending on who looks at it. You, the broadcaster, get the button.
A moderator, or the site owner looking at your channel, is told that you have to connect it.

Mod access can lapse: the stored permission is dropped after 90 days without use, and using
the mod controls keeps it alive. A lapsed step shows an "Expired" badge and the button reads
**Reconnect mod access**. Until you click it, your moderators can't sign in to your mod controls.

## 6. Review viewer sprites

Viewers can turn any picture into a pixel sprite on your fighter page. Nothing reaches the stream until you or a
moderator approves it under **Viewer sprites waiting for review** on the Characters tab's **Viewer sprites** section
(`#characters/review`); its entry in the tab's switcher says how many are waiting, and so does the tab.
Approving puts the viewer in
their sprite; **Turn down** drops the picture; an approved sprite can be removed later. Each viewer can send 6 a day;
the AI redraw is limited to 3 per viewer and 60 per channel a day. After 3 failed redraws in a day, a viewer can try
again the next day (UTC); the pixel version always works. On stream, an approved sprite walks, breathes while it stands,
leans into its strikes and rocks back when it takes a hit. On the fighter page, a viewer can also tap the subject in
their picture (or press **Pick the subject** for the middle of the picture) to cut it out; **Clear tap** goes back to
the automatic cutout. The tap tool is not loaded until the first tap, when it downloads about 9 MB (about 18 MB
uncompressed). If it can't load, the picture uses the automatic cutout.

A viewer can also tick **Add a walk** to have their full-body sprite walk with moving legs. It is off by
default and needs a tap cutout with **Remove the background** on; the first walk downloads a pose model
from Google (about 6 MB more). A walk sprite shows its four frames on the Characters tab with three
buttons: **Approve with walk**, **Approve without walk** (keeps the still, drops the walk) and
**Turn down**. Check each frame before approving with the walk. Chat cannot approve a walk sprite:
`!charac approve @name` points to the Characters tab instead.

On channels that use the PixFray bot, you and your mods can also review from chat: `!charac`
lists who is waiting, `!charac approve @name` approves (add a new name after it to rename the
sprite, for example `!charac approve @name Iron Knight`), `!charac reject @name` turns it down
and `!charac remove @name` takes an approved sprite away. Chat shows no link to the picture, so
open it on the Characters tab first: chat approves only a picture you or a mod has opened there. If the viewer
sends a new one after that, reload the tab and check it again. A sprite with walk frames can only be approved on the Characters
tab, where the four frames are shown; `!charac reject` and `!charac remove` still work from chat.

## 7. Channel point rewards (optional)

Channel point rewards let viewers spend their Twitch channel points on style dollars for their
saved fighter. Style dollars buy looks, hats and build slots, never pets or pet slots (the only shop items that
adds stats), and `!give` can't move them, so channel points don't buy duel strength. Pet slots are paid in duel dollars only, at the prices set in the Shop section of the mod page (the 2nd pet slot is $100 by default, the 3rd $250). Twitch offers
channel points only to Affiliates and Partners; on other channels adding a reward fails and the
page says why.

1. On the mod page's **Stream setup** tab, find **Channel point rewards that add style dollars**.
2. Click **Allow channel point rewards** and approve the permission while signed in to Twitch as
   yourself. You come back to the mod page.
3. Fill in the reward's name (up to 45 characters), its cost in channel points (1 to 1,000,000) and
   the style dollars it adds (1 to 10,000), then click **Add reward**. It shows under channel points on
   Twitch right away.

A channel can have 5 PixFray rewards; delete one to add another. **Delete** removes the reward from
Twitch too; style dollars already added stay. Only you (or the site owner) can add or delete rewards.
Moderators see the rewards and the recent redemptions without the controls.

Each redemption adds the style dollars and the bot says the viewer's new style balance. A viewer without a saved
fighter gets the points back and the bot links the fighter page. **Recent redemptions** lists the
latest 20. If a line says Twitch's request queue wasn't updated, the redemption is still pending in
Twitch's queue: refund or complete it there. If Twitch stops letting PixFray manage the rewards,
the page asks you to allow them again.

## Kick channels

When the site has Kick switched on, Kick streamers and viewers can use PixFray alongside Twitch. Twitch setup stays
as described above.

- **Sign in with Kick.** The home page (`/`) and the bare mod page (`/admin/`) show **Sign in with Kick** beside
  **Sign in with Twitch**. On `/start/` the sign-in button is **Sign in with Kick**, and the sign-up pact asks the
  same questions with Kick's rules instead of Twitch's. Kick sign-in uses the Kick account you stream on; it asks for
  permission to read your channel and, for setup, to post chat as the bot and manage your chat subscription.
- **Eligibility and owner review.** A Kick sign-up turns on at once only when Kick reports active subscribers on the
  channel (`active_subscribers_count > 0`). A channel with no active subscribers is held for the site owner's review
  (`kick_no_subscribers`), and a channel whose details could not be checked is held too (`kick_unchecked`); `/start/`
  says it is waiting for the owner's approval, and you sign in again later to check. The owner approves or turns off
  Kick channels on `/admin/dev/`.
- **OBS overlay.** Add the overlay the same way: **Copy link** or the drag tile gives the short link
  `/o/kick%3A<your-slug>` (for example `/o/kick%3Ademo_ch`), which redirects to
  `/overlay?channel=kick%3A<your-slug>&arena=1`; `/overlay.html?channel=kick:<your-slug>&arena=1` also works. The
  overlay, welcome fight and Control room preview behave as on Twitch, and fighters and duels come through the arena
  socket (Kick has no browser IRC chat).
- **Kick chat connection.** In Stream setup, **Connect chat** subscribes to your Kick `chat.message.sent` webhook
  events. PixFray reads your Kick chat and posts duel replies only as the PixFray bot, never as you or another person's
  account. The bot step never asks you to type `/mod`. If Kick asks for permission again, use **Reconnect Kick**.
  PixFray keeps a sealed Kick broadcaster token to post those bot replies and manage the chat subscription; turning
  PixFray off or disconnecting chat removes the subscription, and turning it back on reconnects it when the token is
  still there.
- **Kick moderators.** In v1 the Kick mod page is for the broadcaster only: a Kick viewer who is not the broadcaster
  sees a gate explaining that only your Kick account opens mod controls, and that Kick moderators use chat commands
  (`!fray off`, `!fray on`, `!resetpair`, `!charac`, `!drop`). Stream setup says the same and has no mod-connect link.
  Kick channels do not have channel point rewards, so that section is hidden. The **Switch account** link on Stream
  setup opens `/start/?switch=1&platform=kick`.
- **Turning PixFray off.** **Turn PixFray off** on Stream setup's **Help & power** section works the same on Kick: it
  stops the overlay, chat commands and viewer page, keeps fighters, ranks and settings, and unsubscribes Kick chat.
  **Turn PixFray back on** resumes the channel and reconnects Kick chat when the broadcaster token is stored. The site
  owner can also turn a Kick channel off and back on from the owner page.

## Local bridge (YouTube, TikTok, Rumble)

You can forward `!` commands from YouTube, TikTok, Rumble or a multi-chat bridge (Streamer.bot, Mix It Up, SAMMI or
your own bot) into your PixFray channel without OAuth, polling or scraping. The bridge posts only `!` command lines to
a per-channel signed HTTPS webhook, and PixFray returns the bot's reply lines in the response so your bridge can post
them back to that chat. Nothing is posted to Twitch or to the other platform by PixFray.

**Get the secret (not yet in the mod page UI).** Sign in as the channel's broadcaster (or the site owner) and call the
admin action once from a terminal with your session cookie:

```sh
curl -X POST "https://pixfray.xyz/api/admin/<channel>" \
  -H "Content-Type: application/json" -H "Origin: https://pixfray.xyz" \
  -b "__Host-mini_session=<your cookie>" \
  -d '{"action":"ingestSecret"}'
```

It answers `{"ok":true,"secret":"...","webhookUrl":"https://pixfray.xyz/api/ingest/<channel>"}`. The secret is shown
only in that answer and is stored sealed; calling `ingestSecret` again rotates it and the old secret stops working at
once. Only the broadcaster or the site owner can call it; moderators cannot.

**Request format.** `POST <webhookUrl>` with headers:

- `Content-Type: application/json`
- `X-PixFray-Timestamp`: current Unix time in **seconds** (requests more than 5 minutes off are refused)
- `X-PixFray-Signature`: `sha256=` plus the hex HMAC-SHA256 of `<timestamp>.<raw body>` keyed with the secret

Payload JSON example (max 4096 bytes; `platform` defaults to `bridge`):

```json
{
  "platform": "youtube",
  "messageId": "yt-abc123",
  "timestamp": 1767225600000,
  "user": { "id": "UC123", "login": "alice", "displayName": "Alice", "color": "#ff0000", "isMod": false, "isBroadcaster": false },
  "text": "!fray"
}
```

`messageId`, `user.id`, `user.login` and `text` (1-512 characters) are required; `timestamp` is optional. A `user.id`
without a `:` is prefixed by platform (`yt:`, `tt:`, `rumble:`, `bridge:`) so it never collides with Twitch or Kick
users; `kick:` and `twitch:` prefixes are refused. `user.login` is lowercased and cleaned to letters, digits and `_`.

Example with `openssl`:

```sh
BODY='{"platform":"youtube","messageId":"yt-abc123","user":{"id":"UC123","login":"alice","displayName":"Alice"},"text":"!fray"}'
TS=$(date +%s)
SIG="sha256=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')"
curl -X POST "https://pixfray.xyz/api/ingest/<channel>" \
  -H "Content-Type: application/json" -H "X-PixFray-Timestamp: $TS" -H "X-PixFray-Signature: $SIG" \
  -d "$BODY"
```

A command answers `{"ok":true,"accepted":true,"reason":"...","reply":"...","replies":["..."]}`; lines that do not
start with `!` are answered `{"ok":true,"accepted":false,"reason":"not_command"}` without waking the room. The same
`messageId` repeated within 10 minutes in one Worker isolate is refused `409 duplicate`; that dedupe is in memory and
not shared across isolates. Commands run through the same room as chat (duels, `!daily`, custom commands, `!fray`
etc.); replies are returned synchronously and the bridge posts them. Bridge rooms use a local chat subscription when
they have no Twitch chat connection, so no Twitch chat is needed. A channel that is off, a disabled platform
(`ENABLED_PLATFORMS`), or a channel with no secret is refused before the room is touched. Twitch channels work too.

## If something doesn't work

The same answers are under "If something doesn't work" at the bottom of Stream setup.

- **The overlay is blank in OBS:** check that **Show overlay on stream** is turned on on the **Control room** tab first,
  then click **Copy link** again and paste the link, check 1920 × 1080, turn off "Shutdown source when not visible", then
  right-click the source and choose Refresh.
- **The bot doesn't answer:** check that **Add the PixFray bot** is Done, then type `!fray debug`;
  the bot health line under Twitch chat connection shows what it last heard and sent.
- **The bot doesn't answer anything at all:** it may be turned off. Type `!fray on` (broadcaster or
  a mod), or turn on **Bot answers commands** under Rules, Chat bot. `!fray off` turns it off again.
- **The bot answers only every other command:** type `/mod pixfray` in your chat.
- **The bot goes quiet when chat is busy:** type `/mod pixfray` in your chat so Twitch lets it keep answering.
- **A command answers "wrong key":** copy that row's reply again and replace the old one.
- **The mod page says "Couldn't load the arena":** the controls stay hidden until the arena loads.
  Click **Try again** in a minute.
- **The mod page says "Too many requests in a few seconds":** clicks came faster than the site allows
  from one network (about 20 requests in 10 seconds, the page's own refreshes included). Wait 10 seconds and
  try again; nothing from the refused clicks was saved.
- **Fighters crowd the stage:** fighters walk on at the most open spot, and each strolls
  about on its own stretch of floor, wider the fewer there are. On a full stage a fighter boxed in
  by its neighbours stands still until there is room. A full stage keeps the
  most recent chatters. A chatter sent off to make room for a newer one comes back when they chat
  again. Chatters who don't fit yet, or who left because the window got narrower or the limit
  dropped, walk on once there is room (with `arena=1`). The stage holds about 29 fighters at
  1920 px and the default size; lowering **Fighter size** on the **Control room** tab (or a smaller `size=` in an older link, docs/PAGES.md) fits more.
- **Mod access expired:** your moderators can't open the mod controls. Click **Reconnect mod
  access** under **Let your moderators help** while signed in to Twitch as yourself.
- **"You've signed in 50 times today":** plain sign-ins wait until 00:00 UTC. The links that reconnect mod access,
  channel point rewards or the bot still work, 10 more times that day, and they sign you in too.

## Turning PixFray off

At the bottom of the Stream setup tab, **Turn PixFray off** stops the overlay, the chat commands
and the viewer page on your channel. Fighters, ranks and settings are kept, and **Turn PixFray
back on** picks up where you left off. If the site owner turned your channel off, only the owner can
turn it back on. Other servers notice the change within about a minute. You can
always turn PixFray off, even after the daily limit of 1,000 changes on your mod page. Past that limit you
can turn it back on 5 more times that day. The count starts over at 00:00 UTC. An
overlay that was already open keeps showing chatters until OBS reloads it; a stopped overlay checks
again every 5 minutes, so turning PixFray back on needs no OBS refresh.
