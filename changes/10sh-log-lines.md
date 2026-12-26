---
bump: patch
---
Log lines and script output from `scripts/logs.ts`, `scripts/ops.ts` and `scripts/devtools.ts` now show a newline,
a tab or a terminal control code in a log message or a reply as a visible escape (`\n`, `\t`, `\u001b`). One log
entry always prints on one line, and a message from chat or a remote reply can't clear or recolor the terminal. Text in
other languages and emoji print as before. A multi-line stack trace now prints on one line with `\n` between its lines.

- `scripts/lib/terminal-text.ts`: the shared escape for one terminal line.
- `scripts/logs.ts`: the kind, message and JSON fields of each line.
- `scripts/ops.ts`: the channel name and chat error in the `postdeploy` status lines.
- `scripts/devtools.ts`: bot replies and the network text it prints.
