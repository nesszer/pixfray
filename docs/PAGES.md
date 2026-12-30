# Pages and overlay options

## Pages

| Page | What it is |
|---|---|
| `/` | The 3D arena home page: what PixFray is, with **Sign in with Twitch**, **Pick your fighter** (or **Back to <channel>** for a returning viewer) and a channel box over five scroll-picked scenes. The same document is served at `/start/`. |
| `/?channel=<login>` | That channel's fighter page. A signed-in viewer can turn a picture into their own sprite under **Your own sprite** (an optional AI redraw first). After picking a picture they can tap the subject to cut it out (or press **Pick the subject** for the middle); the tap tool loads only on the first tap, downloading about 9 MB, and **Clear tap** returns to the automatic cutout. It joins their character list once a mod approves it. Fighters are saved per channel: with none saved here, the page offers the look the viewer saved on another channel. Signed out, the page says the fighter shown is a starting one, and edits made before signing in come back after it. When a save reaches the server but the page can't read the answer, it says the profile may have saved and to reload the page to check, instead of "Not saved". Punctuation after the login (`?channel=miolafff,`, as a chat app may add to a link) is dropped. A character rail under the 3D stage (prev and next arrows, and a window of tiles around the picked fighter) picks the fighter too, as does the character grid. The practice chat (beside the stage on desktop, fixed at the bottom on phones) saves the pick: its line starts as `I fight as <picked fighter>` and is rewritten on every pick unless the viewer is typing, and **Send** posts the same save as **Save profile**. A name that matches no fighter, or more than one, is not saved and the chat says so. Signed out, the button reads **Sign in to save** and the pick stays until the viewer signs in with Twitch. **Try one duel** is a small button under the "On stream" preview for everybody (in the chat panel on desktop, under the Fighter tab on phones) (and **Next: try one duel** replaces the form row after a fresh save with no record). It starts a practice duel: the heading reads "Try one duel here.", the chat input reads `!fight @trainingbot`, **Send** is the only gold button, and the stage pulls back to the viewer's fighter against a rival with HP plates. The duel posts nothing and moves no Elo. On a phone, **Send** brings the stage back into view if the chat has been scrolled past it. When it is won, **Send** gives way to a gold **Copy !fight and open chat**, which copies `!fight @` and opens the channel's Twitch popout chat in a new tab without sending anything; a plain **Fight again** replays the duel. **Back to my fighter** leaves practice at any time and restores the form, input and unsaved look. On a phone (up to 900 px) practice is its own screen: the tabs and everything under them are hidden, the page is at the top, and the stage fills the room between the heading and the chat; leaving practice restores the tabs, the open tab and the scroll position. |
| `/play/` | The example duel: an example chat beside a 3D ring where sending `!fight @rin` plays a sample duel (never reaching Twitch or a real channel), with the channel search and list below it. A returning viewer gets **Back to <channel>** while the list stays reachable by scrolling. |
| `/changelog/` | What changed for players and streamers in each PixFray version, newest first. The subtitle names the version in `package.json`, which is what production runs; code-only releases are in `CHANGELOG.md`. |
| `/privacy/` | What PixFray keeps about viewers and streamers. |
| `/terms/` | The rules for using PixFray, linked in every footer. The contact address comes from `owner.email` in `site.config.js`. |
| `/stream-avatars-alternative/` | For streamers searching for a Stream Avatars alternative: a dated comparison that says where Stream Avatars is better. It names no price for either side. Recheck the docs it cites when you edit it. |
| `/intro/` | Redirects to `/`. |
| `/start/` | Streamer sign-up, serving the same document as `/` (canonical `/`) and what the sign-up open counter counts. Five scenes over one live 3D arena, picked by the scroll: the headline with **Sign in with Twitch** and a channel box, a duel, a loot drop, a raid, and the sign-in again; the setup steps and permissions follow. Type a channel (a name, `@name` or a twitch.tv link) and press **Start the fight**: the name stands over one fighter. It is only text on the page: nothing is looked up, sent or saved, and it never reaches Twitch. A weaker graphics card first gets plain edges, then a smaller picture. Without WebGL or a graphics card, on a machine too slow for it or in a short window, the scenes are sections over pictures and the channel box is left out. Back from Twitch, the channel question or the problem takes the first scene. |
| `/admin/?channel=<login>` | The mod controls, in tabs: Control room, Players, Rules, Characters and Stream setup. The last four are split into sections behind one switcher, so one section shows at a time (see "Mod page sections" below). A signed-in streamer who opens `/admin/` lands on their own channel. Viewer sprites waiting for review are at the top of the Characters tab's first section. The first tab, **Control room** (still addressed as `#live`), is the overlay desk. On the left is the channel's own overlay in a picture: `overlay.html?…&preview=1` inside a frame, so it connects as a viewer and is not counted as the OBS overlay, and it stays silent there; the frame is made only while that tab is in front of you and is taken away when the tab or the window is hidden. Under the picture are **Pause duels**, **Reset everyone's health** and **Cancel open duels and restart rounds**. On the right is one **Overlay** box with every overlay control shown openly: **Show overlay on stream**, **Fighter size** (Small 48, Medium 60 or Large 96 px), **Chat bubbles**, **Hit effects**, **Duel sounds**, **Banner** (Off, Top or Bottom) and the short OBS link in a field with **Copy link**. A closed **More** under them holds the exact 24 to 96 px size slider, **Most characters on stream**, **Open live overlay** and **Open demo duel**. Each control saves the moment you change it and says saving, saved or failed, and a change another mod made appears in the box. When OBS has no overlay open a line by the picture says so and points at the Stream setup step; when the overlay is off the picture reads **Hidden on stream**, and an empty arena says fighters appear when viewers chat. Below both: open duels, then who is in the arena, then the rest. |

Signing in or out comes back to the same page, channel and tab.

### Mod page sections

The last four tabs of `/admin/?channel=<login>` are layered: one switcher (`src/admin/sections.ts`,
`src/admin/sections.css`, DESIGN.md §8) shows one section at a time, as a sticky rail beside it on a wide screen and
one scrolling row of chips above it on a phone. The address is `#<tab>/<section>`:

| Tab | Sections, in order |
|---|---|
| Players (`#players`) | `#players/ranks` Ranks, `#players/gift` Gift dollars, `#players/pair` Pair limit, `#players/crown` Crown race |
| Rules (`#rules`) | `#rules/duels` Duels, `#rules/ranking` Ranking, `#rules/checkins` Check-ins, `#rules/dollars` Dollars, `#rules/shop` Shop, `#rules/history` History |
| Characters (`#characters`) | `#characters/review` Viewer sprites, `#characters/custom` Custom characters, `#characters/pets` Custom pets |
| Stream setup (`#chat`) | `#chat/steps` Setup steps, `#chat/chat` Chat connection, `#chat/commands` Chat commands, `#chat/rewards` Channel points, `#chat/help` Help & power |

- The first tab, **Control room**, stays one long desk and keeps its bare `#live` address.
- Reloading keeps the open section, and going back to a tab in the same visit reopens the section last used there.
  A bare tab address or an unknown section name opens that tab at its first visible section, so old
  `#players`, `#rules`, `#characters` and `#chat` links still work. Links and redirects that pointed at a tab name
  the section that holds the control now: a setup step and the bot joins open `#chat/steps`, the chat connection
  box `#chat/chat`, **Turn PixFray off** and the offline `!daily` test `#chat/help`.
- A section a channel or the viewer's rights hides is absent from the switcher too (the chat connection box,
  **Chat commands**, **Channel points**, **Turn PixFray off**), and permissions are unchanged. If the open section
  becomes hidden, the first visible one opens.
- Rules is one form across its sections: edits made in several of them are kept while switching, one **Save**
  writes them as one version, and **Discard** drops them all. A section with unsaved edits or a wrong value says so
  in the switcher in words, and an error in a closed section names it and links there.
- The switcher shows what needs attention without opening a section: how many sprites wait for review, and on
  Stream setup how many setup steps are undone or whether chat is disconnected. The Characters tab keeps its
  pending count in the tab strip.
- Long notes are cut to one line, with the rest behind a closed **More**. The sample stream and the test chat stay
  in `#chat/steps` beside the checklist, and stop running while another section is open.

## Overlay link options

**Copy link** hands out `/o/<channel>`, which redirects to `/overlay?channel=<channel>&arena=1`. To set link options by hand, use `/overlay?channel=<login>` or `/overlay.html?channel=<login>` plus any of these:

| Option | What it does |
|---|---|
| `channel` | The channel to show. Without it, the overlay shows `defaultChannel` from `site.config.js`. |
| `size=24..96` | Fighter size in pixels (24 to 96, clamped; default 60). New links omit it and follow the channel's **Fighter size** control on the mod page's Control room tab within seconds (with `arena=1`). A link with a valid numeric `size=` keeps that size whatever the setting says; a non-numeric `size=` counts as absent. A smaller size fits more fighters side by side (see `cap`). |
| `cap=1..100` | At most this many fighters (whole numbers; anything else means no limit of its own). With `arena=1`, the lower of this and the channel's on-stream limit applies. The stage also holds at most what fits its width with room to stroll, about width / (1.1 × size): 29 at 1920 px and size 60, 18 at size 96. A new fighter walks on at the most open spot. Each fighter then strolls to spots of its own between its neighbours, rests a moment at each, and keeps its distance: up to 3 × size on a quiet stage, 0.75 × size on a full one. |
| `arena=1` | Show duels. |
| `announce=off\|top\|bottom` | Where the duel banner shows. `off`, the default, shows none. The **Banner** control on the mod page's Control room tab overrides it. |
| `sound=1` | Quiet synthesized duel sounds. The **Duel sounds** switch on the mod page's Control room tab turns the same sounds on for the channel without changing the link: either one on plays them, and a link with `sound=1` keeps playing them whatever the switch says, so copy the link again to drop it. Open overlays with `arena=1` pick the switch up within seconds; without it the link alone decides. The Control room's own picture never plays them (see `mute`). |
| `show=0` | Hides the whole overlay: fighters, nameplates, bubbles, duels, duel bars, banners, announcements, loot chests and coins, effects, the welcome fight and the status text, with no sound and a transparent page. Duels, chat commands, loot and ranks keep working. The **Show overlay on stream** switch on the mod page's Control room tab does the same without changing the link; either one off hides it, and open overlays with `arena=1` (the copied `/o/<channel>` link redirects with it) follow the switch within seconds. Turning it back on shows the present moment, with no replay of what happened while hidden. Without `arena=1` the overlay gets no channel settings, so only the link decides. With the switch off the Control room's picture reads **Hidden on stream**. |
| `bubbles=0` | No speech bubbles (chat messages or win taunts). Duels still show. The **Chat bubbles** switch on the mod page's Control room tab does the same without changing the link; either one off hides bubbles, and open overlays with `arena=1` (the copied `/o/<channel>` link redirects with it) follow the switch within seconds. Without `arena=1` the overlay gets no channel settings, so only the link decides. |
| `fx=off` | No hit glow, sparks, shake, knockout push-in or strike afterimages. A crit or knockout shakes only the struck fighter, never the whole overlay. The **Hit effects** switch on the mod page's Control room tab does the same without changing the link; either one off stops drawing new effects, and open overlays with `arena=1` (the copied `/o/<channel>` link redirects with it) follow the switch within seconds. Without `arena=1` the overlay gets no channel settings, so only the link decides. |
| `mute=1` | Plays no duel sound on that page, whatever the channel's **Duel sounds** switch or the link's own `sound=1` says. The Control room's picture needs no option for it: a `preview=1` page loaded inside a frame is silent on its own, and neither one changes what OBS plays. |
| `demo=1` | A preview with fake chatters. |
| `debug=1` | Debug readout. |

**Copy link** and the OBS drag tile hand out the short address `/o/<channel>` (and `/o/<channel>/`), with the drag tile adding OBS's `layer-*` fields, which OBS reads and takes off the URL. It is a working overlay link: it 302-redirects straight to `/overlay?channel=<channel>&arena=1` in one hop, with `X-Robots-Tag: noindex, nofollow` so it stays out of search results. It is a static redirect (`public/_redirects`), so it costs no Worker request. Any query string on the short address (for example `/o/<channel>?size=72`) is dropped because the destination already carries its own query string; use `/overlay?channel=<channel>&arena=1&...` when you need link options. Existing `/overlay` and `/overlay.html` links keep working unchanged.

The overlay joins chat over anonymous read-only Twitch IRC to show who is chatting
([src/served/chat.ts](../src/served/chat.ts)). Twitch may change anonymous access. Duels and ranks go
through the Worker.

The link and its options stay the same across deploys. The overlay's code lives in `src/served/`
and is served at `/overlay.js` with a `?v=` code hash. After a deploy that changes the overlay's code,
an open overlay reloads itself between duels, at most once a minute, so OBS never needs a manual refresh.

The first overlay a channel ever opens, with an empty stage and no fighter saved yet, plays a short welcome fight between two sample fighters, Pix and Fray, zoomed in to fit the window. It plays once per page load, is never sent to chat or saved, and ends at once when a real player or an open duel arrives. `overlay.html?preview=1` connects as a viewer, so it is not counted as an overlay and gets no welcome. Two things open it: the Control room tab's picture, which is this page inside a frame and runs muted there, and the mod page's **Open live overlay** button, which opens it in its own tab. Only a page without `preview=1` counts as the channel's OBS overlay.
