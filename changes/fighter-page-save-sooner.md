---
bump: patch
---
The fighter page starts loading a signed-in viewer's profile and access check as soon as the session answers,
beside the channel reads, and Save no longer waits for the access check. When the channel catalog lists the
same characters as the early static list, the grid is not built a second time.

- `src/dashboard.ts`: start profile and access from the session answer, apply the admin link when access arrives, and skip a duplicate grid render.
- `src/dashboard/load.ts`: the load helpers.
