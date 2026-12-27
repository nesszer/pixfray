---
bump: patch
---
Test cleanup: removes filler from the test files and helpers (comments, unused arguments, duplicate checks) and makes the bot check-in test assert bob's replies on streams 4 and 6. No server code changed.

- `tests/*.test.ts`, `tests/ui.ts`, `tests/channel-room.ts`: test-only edits; `tests/channel-chat.test.ts` drops the two `!top` and `!changelog` legacy-hint lines.
