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
| `/intro/` | Redirects to `/`. |
| `/start/` | Streamer sign-up, serving the same document as `/` (canonical `/`) and what the sign-up open counter counts. Five scenes over one live 3D arena, picked by the scroll: the headline with **Sign in with Twitch** and a channel box, a duel, a loot drop, a raid, and the sign-in again; the setup steps and permissions follow. Type a channel (a name, `@name` or a twitch.tv link) and press **Start the fight**: the name stands over one fighter. It is only text on the page: nothing is looked up, sent or saved, and it never reaches Twitch. A weaker graphics card first gets plain edges, then a smaller picture. Without WebGL or a graphics card, on a machine too slow for it or in a short window, the scenes are sections over pictures and the channel box is left out. Back from Twitch, the channel question or the problem takes the first scene. |
| `/admin/?channel=<login>` | The mod controls. A signed-in streamer who opens `/admin/` lands on their own channel. Viewer sprites waiting for review are at the top of the Characters tab. |

Signing in or out comes back to the same page, channel and tab.

## Overlay link options

The overlay link is `/overlay.html?channel=<login>` plus any of these:

| Option | What it does |
|---|---|
| `channel` | The channel to show. Without it, the overlay shows `defaultChannel` from `site.config.js`. |
| `size=24..96` | Fighter size in pixels (clamped; default 60). A smaller size fits more fighters side by side (see `cap`). |
| `cap=1..100` | At most this many fighters (whole numbers; anything else means no limit of its own). With `arena=1`, the lower of this and the channel's on-stream limit applies. The stage also holds at most what fits its width with room to stroll, about width / (1.1 × size): 29 at 1920 px and size 60, 18 at size 96. A new fighter walks on at the most open spot. Each fighter then strolls to spots of its own between its neighbours, rests a moment at each, and keeps its distance: up to 3 × size on a quiet stage, 0.75 × size on a full one. |
| `arena=1` | Show duels. |
| `announce=off\|top\|bottom` | Where the duel banner shows. `off`, the default, shows none. The channel setting in the mod controls overrides it. |
| `sound=1` | Quiet synthesized duel sounds. The **Duel sounds** switch on the mod page's Stream setup tab (and its Rules tab) turns the same sounds on for the channel without changing the link: either one on plays them, and a link with `sound=1` keeps playing them whatever the switch says, so copy the link again to drop it. Open overlays with `arena=1` pick the switch up within seconds; without it the link alone decides. |
| `bubbles=0` | No speech bubbles (chat messages or win taunts). Duels still show. The **Chat bubbles over fighters** switch on the mod page's Stream setup tab (and its Rules tab) does the same without changing the link; either one off hides bubbles, and open overlays with `arena=1` (the copied link always has it) follow the switch within seconds. Without `arena=1` the overlay gets no channel settings, so only the link decides. |
| `fx=off` | No hit glow, sparks, shake, knockout push-in or strike afterimages. A crit or knockout shakes only the struck fighter, never the whole overlay. The **Hit effects** switch on the mod page's Stream setup tab (and its Rules tab) does the same without changing the link; either one off stops drawing new effects, and open overlays with `arena=1` (the copied link always has it) follow the switch within seconds. Without `arena=1` the overlay gets no channel settings, so only the link decides. |
| `demo=1` | A preview with fake chatters. |
| `debug=1` | Debug readout. |

The short address `/o/<channel>` (and `/o/<channel>/`) is a working overlay link: it 302-redirects straight to `/overlay?channel=<channel>&arena=1` in one hop, with `X-Robots-Tag: noindex, nofollow` so it stays out of search results. It is a static redirect (`public/_redirects`), so it costs no Worker request. A query string on it is dropped; use `/overlay?channel=<channel>&arena=1&...` when you need link options.

The overlay joins chat over anonymous read-only Twitch IRC to show who is chatting
([src/served/chat.ts](../src/served/chat.ts)). Twitch may change anonymous access. Duels and ranks go
through the Worker.

The link and its options stay the same across deploys. The overlay's code lives in `src/served/`
and is served at `/overlay.js` with a `?v=` code hash. After a deploy that changes the overlay's code,
an open overlay reloads itself between duels, at most once a minute, so OBS never needs a manual refresh.

The first overlay a channel ever opens, with an empty stage and no fighter saved yet, plays a short welcome fight between two sample fighters, Pix and Fray, zoomed in to fit the window. It plays once per page load, is never sent to chat or saved, and ends at once when a real player or an open duel arrives. `overlay.html?preview=1` (the setup page's preview) connects as a viewer, so it is not counted as an overlay and gets no welcome.
