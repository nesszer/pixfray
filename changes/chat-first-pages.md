---
bump: minor
---
The fighter page is built around a practice chat. Its line starts as `I fight as <picked fighter>`; **Send** saves the pick through the same profile form as before, and the bot answers a name that matches no fighter or more than one. A character rail under the 3D stage picks fighters too, and the page shows one preview beside the chat on desktop.

- `src/dashboard/chat-line.ts`: parses the chat line (`I fight as` plus a fighter's id, label or unique prefix).
- `src/dashboard/fighter.ts`: the chat submit handler, and `pickCharacter` shared by the rail, the character grid and the chat.
- `src/dashboard/save.ts`: Send reads **Send** on the fighter page; a second save while one is in flight is ignored.
- `src/dashboard/rail.ts`: the rail tiles, arrows and window around the picked fighter.
- `src/dashboard/fighter.css`: the desktop two-column layout; on phones the chat is fixed at the bottom and folds to a pinned status line past 40 px of scroll.
- `public/dashboard.css`: removed the rules for the old hero card, away bar and top-of-page state that nothing rendered.
- `tests/fighter-chat.test.ts`: the chat line cases.
- `tests/ui.ts`: rail, chat and grid picks agree on one save request; phone log; no overflow at 320 to 1440 px.
