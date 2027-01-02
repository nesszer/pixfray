---
bump: patch
---
Chat panels stay light on long sessions: each panel keeps the newest 200 lines and scrolls to the bottom once per frame instead of forcing a full log layout for every line.

- `src/chat-panel.ts`: cap the log at 200 `<p>` lines, coalesce scroll-to-bottom into one `requestAnimationFrame`, skip hidden or detached logs, and cancel a pending scroll on clear.
