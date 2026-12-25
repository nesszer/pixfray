---
bump: minor
---
The fighter page saves through a practice chat. Its line starts as `I fight as <picked fighter>`; **Send** saves the pick through the same profile form as before, and the bot answers a name that matches no fighter or more than one.

- `src/dashboard/chat-line.ts`: parses the chat line (`I fight as` plus a fighter's id, label or unique prefix).
- `src/dashboard/fighter.ts`: the chat submit handler, and `pickCharacter` shared with the character grid's radio buttons.
- `src/dashboard/save.ts`: the save button reads **Send** on the fighter page.
- `src/dashboard/fighter.css`: the practice chat in the fighter card; on phones the pinned bar keeps its input and Send only.
- `tests/fighter-chat.test.ts`: the chat line cases.
