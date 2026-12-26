---
bump: minor
---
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
