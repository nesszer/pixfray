---
bump: minor
page: Mod page sections
---
The four tabs after the Control room on the mod controls page (`/admin/`) have a second layer. Each one gets a section switcher: a rail beside the section on a wide screen, one scrolling row of chips above it on a phone. A mod or streamer picks the thing to configure and sees only that, instead of a page of everything at once. The address names the section, so `#rules/shop` opens Rules at Shop, a reload keeps it, and going back to a tab in the same visit reopens the section left there. Old tab-only addresses still open their tab, at its first section.

Rules is still one form. Edits made in several sections are kept while switching, one Save writes them as a single version, and Discard drops them all. A section with unsaved edits or a wrong value says so in the switcher in words, and an error in a section that is closed names the field and leads to it. The switcher also shows what needs attention without opening anything: how many viewer sprites wait for review, and on Stream setup how many steps are undone or whether chat is disconnected. A section a channel or a mod's rights hides is absent from the switcher too, and permissions are unchanged.

The sample stream and the test chat stay beside the setup steps, where they help, and stop running while another section is open. The offline `!daily` test, the trouble notes and Turn PixFray off sit together under Help & power. Long explanations are cut to one line, with the rest behind a closed More. Nothing was removed, and no control changed what it does.

- `src/admin/sections.ts` and `src/admin/sections.css`: the one section switcher, used by all four tabs.
- `admin/index.html`: Players, Rules, Characters and Stream setup split into their sections.
- `src/admin/state.ts`: the `#<tab>/<section>` address, the last section per tab for a visit, and old tab hashes.
- `src/admin/rules.ts`: one form across the Rules sections, with a per-section edited or error mark.
- `src/admin/setup-side.ts` and `src/admin/stream.ts`: the sample stream and its refresh pause off screen.

<!-- page -->
- New: Players, Rules, Characters and Stream setup each have a section switcher, so one section shows at a time.
- New: A mod page address can name a section, such as `#rules/shop`, and a tab reopens the section you last used.
- New: A Rules section with unsaved edits or a wrong value is marked in the switcher, and a closed one names its field.
- New: Stream setup groups the offline `!daily` test, the trouble notes and Turn PixFray off under Help & power.
- Changed: Rules saves across sections as one version: one Save writes them all, and Discard drops them all.
- Changed: The switcher counts sprites waiting for review, and setup steps left to do or a disconnected chat.
- Changed: Long notes are cut to one line, with the rest behind a closed More. The sample stream only runs in Setup steps.
