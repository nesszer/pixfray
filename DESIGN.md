# PixFray design

Applies to every page PixFray renders: the 3D arena home page (`/`), the full-screen onboarding screen (`/start/`),
the example duel and channel picker (`/play/`), a channel's fighter page (`/?channel=`), `/changelog/`, the mod page
(`/admin/`), the owner page, the not-found page and the OBS overlay.
The look is a **night arena tavern**: warm near-black wood, one gold trim accent, Fraunces headings, and the 3D
arena scene behind the page. Everything here is already built in `public/dashboard.css` (pages), `src/start.css`
(the home page), `src/start-onboarding.css` (the onboarding screen) and `src/intro/intro.css` (`/play/`); this file
says how to use it. Read it before changing any page.

## 1. Who each page is for

Write one line for yourself before laying anything out: who opens this page and what they came to do.

| Page | Reader and job | First screen holds |
|---|---|---|
| `/` | A viewer or streamer who heard of PixFray: learn what it is, then sign in or pick a fighter | The 3D arena's five scenes with the headline, **Sign in with Twitch**, **Pick your fighter** (or **Back to <channel>**), the channel box and the live 3D fight |
| `/play/` | A viewer: try a duel, then find the stream they watch | The example chat beside the 3D ring above "Which stream are you watching?", the search and the channel rows |
| `/changelog/` | A viewer or streamer: see what changed and when | The current version, then releases newest first |
| `/?channel=` | A viewer: build their fighter and save it | The 3D fighter stage with its character rail, the "On stream" preview with **Try one duel**, and the practice chat with **Send** |
| `/start/` | A streamer back from Twitch: confirm their channel and agree to the terms | The full-screen onboarding card over the dark-to-bright 3D arena with three torches: the channel question, the pact chat and wax seal, or the problem Twitch sent them back with. Only the small PixFray logo and **Back to home** link sit above it |
| `/admin/` | A mod or the broadcaster: run duels live | The live state, Pause duels, the setup checklist |
| overlay | Stream viewers, through OBS | Fighters and duels only, on a transparent page |

- Tools (`/?channel=`, `/admin/`) put controls first and explanation second, in one line of how-to at most.
- Every screen has **one gold primary button**. On a page that the header's "Pick your fighter" points to, that
  button drops to plain so the page's own action stays the only gold one. On Stream setup the drag tile (`.obs-tile`)
  is the main action, so Copy link is gold only where the tile can't show.

## 2. Structure

- One `h1` per page that says the subject in plain words ("Set up PixFray on your Twitch channel",
  "Duel controls for nesszerra"). Headings are sentence case and upright.
- Every page uses the shared header (brand to `/`, plain links, "Pick your fighter" to `/play/` as a gold-edged
  button, "For streamers" to `/start/`) and the shared quiet footer ("Pick your fighter" to `/play/`,
  "For streamers" to `/start/`, then Changelog, Privacy, Terms, Source). Don't build a page-specific header. The home page
  (`/`) keeps "Pick your fighter" and "Set it up" to `#setup` in its header; channel pages have
  "See a duel" to `/play/` beside their own "Pick your fighter" button. The onboarding screen (`/start/` with
  `?error=`, `?confirm=` or `?switch=`) keeps only the small PixFray logo and a **Back to home** link, with no top
  menu or footer.
- Tabs hold sections on the fighter and mod pages (`.tabs`, `role="tab"`, arrow keys move between them, the hash
  follows the tab). Ranks and Rules are reading tabs: switching to them never moves the page.
- Separate sections with space and 1px rules, never with nested boxes. A picture may keep its corner brackets;
  the copy around it sits straight on the page.
- Text is left-aligned at reading width (`--measure`, 68ch). Tables use the full width of their column.

## 3. Copy

- Plain and concrete, with a light arena voice allowed in headings and empty states ("This page drifted off the
  island", "Lost in the arena? Type !fray"). Instructions, errors and buttons stay plain.
- Buttons say what happens: "Save profile", "Sign in with Twitch", "Copy link", "Connect chat", "Need $40 more".
  Never "Get started", "Learn more" or "Submit".
- Name chat commands exactly as typed (`!fight @name`, `!accept`) in `code`.
- Errors say what went wrong and what to do next. A locked or unavailable control says why, in quiet text.
- No marketing filler, exclamation marks or emoji in headings, buttons or bot lines. Never invent numbers,
  channels or fighters for a page; demos use `demo=1` data and say so. The example fight on `/` uses the name the visitor types and says its chatters are made up.

## 4. Visual rules

- **Theme:** dark always (`color-scheme: dark`); it sits next to OBS. No light theme.
- **Color:** use the tokens only. Backgrounds `--bg` `--surface` `--raised` `--panel`; rules `--border`
  `--border-strong`; text `--text` `--text-2` `--text-3`. **Gold (`--accent` / `--trim`) is the one accent**: links,
  the primary button, the selected item, the active tab underline and the brand mark. `--positive` and
  `--negative` mean win/loss or ok/error and always repeat a word, never carry meaning alone. Never add a new color.
- **Type:** Fraunces (`--font-display`) for `h1`–`h3`, legends, the brand and channel names; the system sans for
  everything else. Scale 12/14/16/20/24/32/44 px (`--text-xs`…`--text-3xl`); hero titles may go to 52–56 px, never more.
  Weight 650 for headings and strong labels. Small text never goes under 14 px except badges and captions (12).
  Numbers use tabular figures (`.num`, `font-variant-numeric: tabular-nums`). Monospace is only for commands,
  links to copy and keys.
- **Space:** the `--space-1`…`--space-9` scale (4–96 px). No other values.
- **Shape:** `--radius-sm` (4 px) on buttons, inputs, badges and chips; `--radius` (6 px) on panels. A 1px border
  or a background, not both plus a shadow. Shadows only on layers that float (the pinned phone preview).
- **Selection is a lock-on:** a picked tile, build, channel row or the 3D stage gets the four gold corner brackets
  (`--lock` via `border-image`), not a filled gold box.
- **Pixel art stays pixel art:** sprites draw at whole-pixel scale with `image-rendering: pixelated`.
- **Pixel gradient:** stepped, ordered-dither square pixels from existing color tokens only (`--bg` through
  `--border-strong` / `--chart-3` to `--accent`), rendered as static CSS/SVG or a crisp PNG under 150 KB with
  `image-rendering: pixelated` and no JS animation; use only at purposeful seams (art-to-page dissolves or one accent
  rim), never behind text or as wallpaper.

## 5. Motion

- The arena moves only as **baked stills scrubbed by scroll** (`src/scrub.ts`, `public/assets/scene/seq/`). Only the
  home page (`/`, its five-scene arena), the onboarding screen (`/start/`, the same arena with stepped torch lighting),
  the `/play/` example duel picture and the `/?channel=` fighter stage run live WebGL.
- The home page (`/`) scrolls through five scenes of one 3D arena (`src/start-scene.ts`). It stops off screen. On a slow
  machine it drops smooth edges first, then resolution (`src/start-pace.ts`), and with reduced motion each scene is one still that only a button changes. Without
  WebGL or a graphics card, on a machine too slow for it or in a window too short for the copy, the same scenes are sections over
  pictures (`public/assets/scene/start-*.webp`). No name is ever written across the scene: a typed one stands only on
  the small tag over the fighter.
- The onboarding screen (`/start/` with `?confirm=`, `?error=` or `?switch=`) shares that 3D arena behind its card: it starts dark,
  each pact answer lights one of three big torches, and holding the wax seal lights the whole arena. Without WebGL or a graphics
  card, a still picture uses CSS brightness steps for the same light levels.
- Other motion is feedback for an interaction: hover lift, tab panel settling, the Save bar on Rules and the fighter page's phone chat stepping aside. No
  entrance or decorative scroll animations.
- Everything respects `prefers-reduced-motion`: scrubs cut to whole steps, and the `/play/` example duel jumps to its result.
- The `/play/` example duel keeps its frame budget: it caps resolution and steps quality down on slow machines. Don't add work
  per frame without measuring it.

## 6. Overlay (OBS)

- Transparent page at 1920x1080; nothing but fighters, nameplates, speech bubbles, duel effects, loot drops and the chat boss. No panels, no logo, no duel winner banner (the bot names the winner in chat).
- The chat boss stands on the right, behind the fighters, 4 to 5 times their height at a whole-number pixel scale. Its name, health bar, time and !hit sit right above it as outlined game text, never in a box. It is the only thing that may announce a result on stream: one line for how it ended and one for the top hitter, gone within 6 seconds.
- Each chat boss has its own entrance, built from who it is: Golem is assembled from falling boulders, Frost Dragon flies over and dives, Ancient Treant grows out of the floor, Shuten Oni steps out of a red cut, Eight Head Serpent erupts from below, Bronze Giant leaps in with his hammer; a boss without its own drops in and slams. Each has a build-up, a hush, one main hit, a strike at the fighters, its name big for half a second, then the sign, finished 4.5 to 6.5 seconds after it opens (the plain drop: 4.3). At most two jolts of the overlay over 6 px, no full-screen flash, no dimming of the game, and the sky above the boss is used for at most 2 seconds.
- Duel effects are 2D (glow, sparks, shake, knockout push-in) and turn off with `fx=off` or the channel's hit
  effects switch; duel sounds turn on with `sound=1` or the channel's duel sounds switch. Chat messages
  over fighters are off until the channel's chat messages switch or `chat=1` turns them on; win taunts turn off with
  the win taunts switch, and `bubbles=0` hides both (`src/served/switches.ts`, one entry per switch). Size and
  cap come from the URL options in `docs/PAGES.md`.
- Name tags are outlined game text (16 px bold, title 13 px), never a plate. They share two rows under the floor line: a tag in the way slides sideways up to half a fighter, then drops to the title row; a name beats a title. Floating text and dice start above the health numbers, pets and hats.
- Light is a stepped round pixel glow (drawPixelGlow), never stacked boxes.

## 7. Responsive

- It must read correctly at **390 px and 1280 px**. Breakpoints: 900 (stacked layout, pinned preview, fixed Save
  bar on Rules and the fighter page's phone chat), 760 (phone header, wrapping tabs), 480 (single column).
- Touch targets are at least 44 px. Tabs and filter chips wrap or show that they scroll (a fade at the edge).
- Wide tables scroll inside `.table-wrap`, or drop detail columns on phones (`.wide-only`, column rules for
  `#leaderboard`, `#duels`, `#players`, `#ranks`). No horizontal page overflow, ever.
- The phone Save bar on Rules never covers content: it steps aside while scrolling down, and focused fields scroll clear
  of it (`scroll-padding-bottom`).
- On the fighter page's phones the practice chat is fixed at the bottom (212 px plus the safe-area inset). Past 40 px of
  scroll it folds to a pinned status line plus the input and **Send**; focusing the input moves nothing. It steps aside at
  the footer and on Ranks and Rules when there is nothing to save or say (`src/dashboard/fighter.css`, `src/dashboard.ts`).
  On a phone held sideways (up to 500 px tall) it sits in the bottom right corner beside the stage and never folds.
  The stage stays as a small sticky strip while scrolling; the topbar is not sticky on phones, so the strip sticks at the top.

## 8. Primitives

All in `public/dashboard.css`; use these names instead of new ones.
- **Layout:** `.page`, `.page-header` (`h1`, `.subtitle`, `.meta`), `.section`, `.stack`,
  `.split`, `.hero` / `.hero-grid`, `.landing`, `.with-index`.
- **Blocks:** `.summary`, `.card`, `.callout[.warning|.negative]`, `.note`, `.hint`, `.caveat`, `.muted`,
  `.small`, `.status[.ok|.error|.warning]`.
- **Numbers:** `.stat-strip` > `.stat` (`.label`, `.value`, `.delta.up|.down`), `.table-wrap` > `table.data`
  (`td.num`, `tr.total`, `tr.me`, `tr.podium`), `.bars`.
- **Controls:** `.btn`, `.btn-primary`, `.btn-small`, `.btn-danger`, `.badge[.positive|.negative|.warning]`,
  `.toolbar`, `.controls`, `.config-grid`, `.config-bar` (sticky Save), `.tabs`, `.filter-buttons`, `.swatches`.
- **Mod page sections** (`src/admin/sections.css`): `.sec-layout` > `.sec-nav` > `.sec-link`, one section open at a
  time and keyed by `#<tab>/<section>`. Wide screens get a sticky left rail beside `.sec-main`; phones get one
  scrolling chip row that fades at the edge when `.sec-nav` has `.can-scroll-right`. The open section's link holds
  `aria-current="true"`; this is a `nav` of links, never a `role="tablist"` nested inside the page's `.tabs`.
- **PixFray pieces:** `.showcase` (3D stage with lock-on), `.preview` (on-stream view),
  `.char-grid` > `.char-option`, `.build-bar` > `.build`, `.upgrade-list`, `.checklist`, `.setup-steps`,
  `.obs-tile` (drag into OBS), `#picks` (setup quick picks: `label.pick` in a `fieldset`, lock-on when checked),
  `.channel-list` > `.channel`, `.stage` (overlay demo), `.nameplate`, `.fight-chat` (the practice chat beside the stage, `src/dashboard/fighter.css`), `.fight-rail` > `.rail-tile` (the character rail under the stage, with `.rail-arrow` at each end), `.fight-stage` (the fighter page's 3D stage), `#practice-copy` and `#practice-again` (the buttons after a practice win), `#next-duel` (**Next: try one duel** after a fresh save). No page uses `.fighter-card` any more.

## 9. Avoid

Each of these came back in a review round. Check for them by name.

1. **Card soup:** a panel inside a panel, or three frames where one will do.
2. **Second gold button:** more than one `.btn-primary` on a screen, or the header button competing with the page's.
3. **Gold fill selection:** a filled gold box instead of the lock-on corners.
4. **New color or size:** a hex value, font size, radius or spacing outside the tokens.
5. **Live backdrop:** a live WebGL scene behind a page's text. Only the home page (`/`) and the onboarding screen (`/start/`) have one: the five-scene arena is the home page's subject, the onboarding screen shares the arena with its card, and a shade keeps the copy readable. `/play/` runs its example duel picture beside the copy, and `/?channel=` runs the fighter stage as a tool.
6. **Dimmed steps:** marking the active step by fading the others; the active step is the open one, and the rest fold to one line at full contrast.
7. **Fake controls:** a picture of controls (the locked mod-page preview) drawn so it looks clickable.
8. **Hidden row:** chips or tabs cut off at the edge with no sign they scroll.
9. **Covered content:** a sticky or fixed bar sitting over fields, the footer or the last row.
10. **Squeezed table:** a data table at prose width, or numbers left-aligned.
11. **Smooth sprites:** pixel art scaled with smoothing, or at a fractional scale.
12. **Generic SaaS:** gradients, glow blobs, glass blur, pill shapes, emoji headings, a hero slogan with two buttons.

## 10. Verify before handing over

1. `bun run test:ui:box` passes (page structure, overflow at both widths, one sign-in button, tab behavior). Overlay changes: `bun run test:all:box` too.
2. Look at every changed page at 1280 and 390 px in headed Chrome, signed in and signed out. Check the reader's
   job is obvious in the first screen, nothing overflows or is clipped, and the empty states read as sentences.
3. Fix problems with these rules and tokens, not by hand-tuning one page.

## 11. Changing this file

A rule earns its place when a review keeps catching the same problem. Put the fix in the narrowest place: a class
or token in `dashboard.css` for mechanics, a check in `tests/ui.ts` for anything testable, and prose here for
judgment. Recheck the affected pages at both widths after the change.
