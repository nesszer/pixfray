---
bump: patch
---
Tests: the fake site drops a reply table nothing filled, and the two test files that start a tool as a child process share one runner.

- `tests/run-child.ts`: the shared runner, used by `tests/site-check-fake.ts` and `tests/tool-speed.test.ts`.
- `tests/site-check-fake.ts`: a chat word such as `constructor` now gets the plain "ok" reply; before, the empty table matched a built-in function and the answer was `replies: [null]`.
